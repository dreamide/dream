import { randomUUID } from "node:crypto";
import {
  HOST_CAPABILITIES,
  HOST_PROTOCOL_VERSION,
} from "@dream/protocol/host-protocol.js";
import { CHAT_KIND } from "@dream/protocol/project-kinds.js";
import { startApiServer } from "../api/app.js";
import {
  getBrowserToolRelay,
  setBrowserToolRelay,
} from "../api/browser-bridge.js";
import { stopAntigravityAcpClient } from "../api/chat/antigravity-acp-client.js";
import { stopCodexAppServer } from "../api/chat/codex-app-server-client.js";
import { createDelegationService } from "../api/chat/delegation.js";
import { createRunConfig } from "../api/chat/run-config.js";
import { createRunScheduler } from "../api/chat/run-scheduler.js";
import { createTurnRegistry } from "../api/chat/turn-registry.js";
import { executeChatRequest } from "../api/chat-routes.js";
import { createHostSocket } from "../api/host-socket/host-socket.js";
import { getProvider } from "../api/providers/registry.js";
import { startRemoteApiServer } from "../api/remote-app.js";
import { createSocketTickets } from "../api/shared/socket-tickets.js";
import { stopSkillWatchers } from "../api/skills/watch.js";
import {
  awaitingApprovalChatIds,
  onToolApprovalsChange,
} from "../api/tool-approvals.js";
import { resolveStateDatabasePath } from "../persisted-state.js";
import { createProcessSessionManager } from "../process-sessions.js";
import { acquireStateLock } from "../storage/state-lock.js";
import { detectAvailableTerminalShells } from "../terminal-shells.js";
import { createHostAuth } from "./auth/host-auth.js";
import { createHostCatalog } from "./catalog.js";
import {
  createCatalogReadPool,
  createCatalogSaveQueue,
} from "./catalog-storage.js";
import { createCatalogIndex } from "./catalog-view.js";
import { sweepChatAttachments } from "./chat-attachments.js";
import { createChatHousekeeping } from "./chat-housekeeping.js";
import { configureHostDataDirectory } from "./host-paths.js";
import { createHostSecrets, hostSecretsFileFor } from "./host-secrets.js";
import { createHostSettings } from "./host-settings.js";
import { createHub } from "./hub.js";
import {
  createHostProofSigner,
  hostIdentityFileFor,
  loadHostIdentity,
} from "./identity.js";
import {
  migrateDedicatedFolders,
  removeManagedFolders,
  sweepManagedFolders,
} from "./managed-folders.js";
import { createRemoteAccess } from "./remote-access/remote-access.js";
import { createSchedules } from "./schedules.js";
import { createHostStateBus } from "./state-bus.js";

/**
 * The home host interface (home-host.js), and what a daemon reads besides:
 * `getHostDescriptor`, who this host is, for its run record; `isBusy`,
 * whether anything is going on, for its idle shutdown. Its
 * `startRemoteAccess` resolves with the remote access status.
 * @typedef {import("./home-host.js").HomeHost & {
 *   getHostDescriptor: () => {
 *     capabilities: readonly string[],
 *     fingerprint: string,
 *     hostId: string,
 *     hostProtocolVersion: number,
 *     publicKey: string,
 *     version: string | null,
 *   },
 *   isBusy: () => boolean,
 * }} Host
 */

/**
 * @param {{
 *   dataDirectory: string,
 *   stateDatabasePath?: string,
 *   diagnosticsEnabled?: boolean,
 *   trackActivity?: boolean,
 *   buildId?: string | null,
 *   version?: string | null,
 *   getStateWriter?: () => object,
 *   kind?: string,
 *   onShutdownRequest?: (reason: string) => void,
 *   lifecycle?: { idleTimeout: number, request?: (action: "stop" | "restart") => boolean },
 *   lockDetails?: Record<string, unknown>,
 *   remoteOverride?: Parameters<typeof createRemoteAccess>[0]["override"],
 * }} options
 *   `lockDetails`: more for the state lock's record (a daemon's run
 *   directory and owner), so a desktop can find a host on its database.
 *   `remoteOverride`: remote access set when the host started.
 *   `dataDirectory`: where the host keeps its files.
 *   `diagnosticsEnabled`: whether terminal flow-control diagnostics are served.
 *   `trackActivity`: count in-flight requests so `isBusy` sees them (a
 *   daemon's idle shutdown needs it; the local host does not).
 *   `version`: the app version this host was built from, for host-info.
 *   `getStateWriter`: the writer the host's writes go through (a
 *   `StateWriter`, storage/save-queue.js). The local host shares Electron
 *   main's save queue while they share a database (one writer per file);
 *   without it the host starts its own. Catalog reads go through the host's
 *   own read pool, which opens the file once the writer is `ready`.
 *   `kind`: what runs this host (`desktop`, `daemon`), named in its state
 *   lock so a second host can say who has the data.
 *   `onShutdownRequest`: a daemon's own shutdown, asked for over the local
 *   API (`POST /api/host/shutdown`, the launch token's holder only): a
 *   clean stop that flushes writes, where a signal cannot (Windows).
 *
 * Throws StateLockedError (storage/state-lock.js) when another process already runs
 * a host on the same state database.
 * @returns {Host}
 */
export function createHost({
  dataDirectory,
  stateDatabasePath,
  diagnosticsEnabled = false,
  trackActivity = false,
  buildId = null,
  version = null,
  getStateWriter,
  kind = "host",
  onShutdownRequest,
  lifecycle,
  lockDetails = {},
  remoteOverride = null,
}) {
  configureHostDataDirectory(dataDirectory, stateDatabasePath);
  const databasePath = resolveStateDatabasePath();
  // One host per state database: its catalog has one writer.
  const releaseStateLock = acquireStateLock(databasePath, {
    details: lockDetails,
    kind,
  });
  // Before anything else: a host that cannot say who it is serves nobody.
  const identityFile = hostIdentityFileFor(databasePath);
  const identity = loadHostIdentity(identityFile);
  const signHostProof = createHostProofSigner(identityFile);

  let ownWriter = null;
  const getWriter =
    getStateWriter ??
    (() => (ownWriter ??= createCatalogSaveQueue({ databasePath })));

  let readPool = null;
  const getReader = () =>
    (readPool ??= createCatalogReadPool({
      databasePath,
      whenReady: () => getWriter().ready(),
    }));

  // Paired devices' sessions, for the remote listener and the management
  // routes on the local one (auth/host-auth.js).
  const auth = createHostAuth({ getReader, getWriter });

  const catalogIndex = createCatalogIndex();
  const hostSocket = createHostSocket({ catalogIndex });
  // Agents here use the browser of a window that has their project open
  // (the desktop app's own browser wins where there is one).
  setBrowserToolRelay(hostSocket.browser);
  const processSessions = createProcessSessionManager({
    emit: hostSocket.terminals.publish,
  });
  hostSocket.terminals.bindSessions(processSessions);
  const socketTickets = createSocketTickets();
  // Turns run on the host, detached from the requests that start them;
  // every client hears when one starts and ends.
  const turns = createTurnRegistry({
    onChange: ({ chatId, running, ending }) => {
      hostSocket.catalog.publish({
        chatId,
        kind: "turn",
        origin: null,
        running,
        ...(ending ? { ending } : {}),
      });
      if (!running) {
        housekeeping.turnEnded(chatId);
        scheduler.dispatch(chatId);
      }
    },
  });
  const bus = createHostStateBus({
    events: hostSocket.catalog,
    getReader,
    getWriter,
    index: catalogIndex,
  });
  const catalog = createHostCatalog({
    bus,
    getAwaitingApprovalChatIds: awaitingApprovalChatIds,
    getRunningChatIds: turns.streamingChatIds,
    onChatsRemoved: ({ chatCheckpoints = [], managedFolders = [] } = {}) => {
      void sweepChatAttachments(catalog);
      // Wait for purged folders to be deleted before sweeping, then drop
      // their checkpoints (the folder itself is gone).
      const foldersRemoved = removeManagedFolders(managedFolders, {
        claimed: () => catalog.listProjectPaths(),
      });
      void foldersRemoved.then(() =>
        sweepManagedFolders(catalog, { kinds: [CHAT_KIND] }),
      );
      void housekeeping.chatsRemoved(chatCheckpoints, foldersRemoved);
    },
  });
  // What the Host finishes itself in every chat: titles, the time a turn
  // ended, removed chats' checkpoints.
  const housekeeping = createChatHousekeeping({ catalog });
  // A chat waiting on its user is news to every client, open or not.
  const stopApprovalEvents = onToolApprovalsChange(({ awaiting, chatId }) =>
    hostSocket.catalog.publish({
      awaiting,
      chatId,
      kind: "approval",
      origin: null,
    }),
  );
  // The run defaults and MCP servers every client shares, and what a run
  // that leaves them out is given.
  const hostSettings = createHostSettings({
    bus,
    secrets: createHostSecrets(hostSecretsFileFor(databasePath)),
  });
  const runConfig = createRunConfig({ catalog, hostSettings });
  const scheduler = createRunScheduler({
    catalog,
    turns,
    execute: (request, options) =>
      executeChatRequest(request, { ...options, runConfig }),
    onSubmitted: housekeeping.submitted,
    prepare: runConfig.resolve,
  });
  const delegation = createDelegationService({
    catalog,
    scheduler,
  });
  scheduler.setDelegation(delegation);

  const schedules = createSchedules({ catalog, runConfig, scheduler });

  // The Hub API's service: what any app asks of this Host.
  const hub = createHub({
    catalog,
    describeHost: () => getHostDescriptor(),
    hostSettings,
    housekeeping,
    providers: {
      checkReady: (provider) => getProvider(provider).checkReady(),
    },
    runConfig,
    scheduler,
    turns,
  });

  let requestsInFlight = 0;
  const activity = trackActivity
    ? {
        begin: () => {
          requestsInFlight += 1;
        },
        end: () => {
          requestsInFlight = Math.max(0, requestsInFlight - 1);
        },
      }
    : undefined;

  // Who this host is and what it speaks: nothing about where its files
  // are, and no credential. Clients check it before applying a catalog.
  const getHostDescriptor = () => ({
    capabilities: HOST_CAPABILITIES,
    fingerprint: identity.fingerprint,
    hostId: identity.hostId,
    hostProtocolVersion: HOST_PROTOCOL_VERSION,
    publicKey: identity.publicKey,
    version,
  });

  const instanceId = randomUUID();
  const startedAt = new Date().toISOString();
  const getHostInfo = () => ({
    ...getHostDescriptor(),
    arch: process.arch,
    buildId,
    workload: {
      clients: hostSocket.getClientCount(),
      terminals: processSessions.activeCount(),
      turns: turns.runningChatIds().length,
      schedules: schedules.upcomingCount(),
    },
    remote: remoteAccess.status().phase,
    remoteOrigin: remoteAccess.status().address,
    pid: process.pid,
    platform: process.platform,
  });

  let server = null;
  let remoteServer = null;
  const remoteAccess = createRemoteAccess({
    override: remoteOverride,
    proxy: {
      close: async () => {
        const closing = remoteServer;
        remoteServer = null;
        await closing?.close();
      },
      hostId: () => identity.hostId,
      listen: async (options) => {
        if (!server) throw new Error("Start the host's local listener first.");
        if (remoteServer) await remoteServer.close();
        remoteServer = null;
        remoteServer = await startRemoteApiServer(services(), {
          ...options,
        });
        return { origins: remoteServer.origins, port: remoteServer.port };
      },
    },
  });

  /** What both listeners serve, besides their own guards. */
  const services = () => ({
    signHostProof,
    activity,
    auth,
    onShutdownRequest,
    remoteAccess,
    catalog,
    delegation,
    getHostDescriptor,
    getHostInfo,
    hostControl: { instanceId, startedAt, lifecycle },
    hostSettings,
    hostSocket: { socket: hostSocket, tickets: socketTickets },
    hub,
    schedules,
    scheduler,
    terminals: {
      detectShells: detectAvailableTerminalShells,
      diagnosticsEnabled,
      sessions: processSessions,
    },
    turns,
  });

  return {
    /** The host is in the process that holds it. */
    mode: /** @type {const} */ ("in-process"),

    processSessions,
    getHostDescriptor,

    /**
     * Whether anything is going on: a client on the host socket, a live
     * terminal, a running turn, a schedule with a time to come, or (with
     * `trackActivity`) a request still being answered.
     */
    isBusy: () =>
      // Remote access on: paired devices may arrive at any time.
      remoteAccess.status().enabled ||
      hostSocket.getClientCount() > 0 ||
      processSessions.hasActiveSessions() ||
      turns.runningChatIds().length > 0 ||
      schedules.hasUpcoming() ||
      requestsInFlight > 0,

    /**
     * Starts serving the host's API on loopback.
     * @param {{ apiToken: string, port: number }} options
     *   `port` 0 picks a free port.
     * @returns {Promise<number>} the port it listens on
     */
    async listen({ apiToken, port }) {
      if (server) throw new Error("Host is already listening.");
      // Before any event: the catalog channel filters each client's events
      // with it.
      await catalog.loadIndex();
      await migrateDedicatedFolders(catalog).catch((error) => {
        console.warn("Unable to migrate managed folders.", error);
      });
      await catalog.discardPendingHtml();
      await scheduler.initialize();
      // Removals a previous run could not finish.
      void sweepChatAttachments(catalog);
      void sweepManagedFolders(catalog);
      // Paired devices' sessions; local work never waits on them. A failed
      // load is tried again by the next remote request, which fails closed.
      await auth.load().catch((error) => {
        console.warn("Unable to load device sessions.", error);
      });
      server = await startApiServer({
        ...services(),
        apiToken,
        publicOrigins: () => remoteServer?.origins ?? [],
        port,
      });
      await schedules.start().catch((error) => {
        console.warn("Unable to start the schedules.", error);
      });
      return server.port;
    },

    /**
     * Remote access as configured (host/remote-access/): call after
     * `listen`, once. Starts the remote listener when access is on, and
     * resolves with the remote access status.
     */
    startRemoteAccess: () => remoteAccess.start(),

    /**
     * Stops every terminal, closes the API server and its state readers,
     * and flushes the host's own state writer (a shared one is its owner's
     * to flush).
     */
    async close() {
      stopApprovalEvents();
      stopSkillWatchers();
      await schedules.close();
      await scheduler.close();
      // Codex and Antigravity turns run through one shared server per host.
      await stopCodexAppServer().catch((error) =>
        console.warn("Could not stop the Codex app server.", error),
      );
      await stopAntigravityAcpClient().catch((error) =>
        console.warn("Could not stop the Antigravity ACP server.", error),
      );
      if (getBrowserToolRelay() === hostSocket.browser) {
        setBrowserToolRelay(null);
      }
      await processSessions.stopAllProcesses();
      await remoteAccess.close();
      const closingRemote = remoteServer;
      remoteServer = null;
      await closingRemote?.close();
      const closing = server;
      server = null;
      await closing?.close();
      // Closed for good: a read after this (a stopped turn's last save)
      // is refused rather than starting new reader threads.
      await readPool?.close();
      await ownWriter?.flushAndClose();
      releaseStateLock();
    },
  };
}
