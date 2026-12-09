// The host: everything a project needs from the machine it lives on (its
// files, the agent CLIs, terminals, git and the state database) behind one
// HTTP + WebSocket API. Nothing here imports Electron (host-boundary.test.js
// enforces it), so the same module runs in-process as the local host inside
// Electron's main process and as a standalone daemon on an SSH host
// (daemon.js).
import path from "node:path";
import {
  HOST_CAPABILITIES,
  HOST_PROTOCOL_VERSION,
} from "@dream/protocol/host-protocol.js";
import { Hono } from "hono";
import { registerHostRoutes, startApiServer } from "../api/app.js";
import {
  getBrowserToolRelay,
  setBrowserToolRelay,
} from "../api/browser-bridge.js";
import { stopAntigravityAcpClient } from "../api/chat/antigravity-acp-client.js";
import { createBotTools } from "../api/chat/bot-tools.js";
import { stopCodexAppServer } from "../api/chat/codex-app-server-client.js";
import { createDelegationService } from "../api/chat/delegation.js";
import { createRunConfig } from "../api/chat/run-config.js";
import { createRunScheduler } from "../api/chat/run-scheduler.js";
import { createTurnRegistry } from "../api/chat/turn-registry.js";
import { executeChatRequest } from "../api/chat-routes.js";
import { deleteChatCheckpoints } from "../api/checkpoints/service.js";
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
import { grantOf } from "./auth/grants.js";
import { createHostAuth, LOCAL_PRINCIPAL } from "./auth/host-auth.js";
import { sweepBotHomes } from "./bot-homes.js";
import { createBotScheduler } from "./bot-scheduler.js";
import { createBotService } from "./bots.js";
import { createHostCatalog } from "./catalog.js";
import {
  createCatalogReadPool,
  createCatalogSaveQueue,
} from "./catalog-storage.js";
import { grantView, kindsView } from "./catalog-view.js";
import { sweepChatAttachments } from "./chat-attachments.js";
import { removeChatFolders, sweepChatFolders } from "./chat-folders.js";
import { createChatHousekeeping } from "./chat-housekeeping.js";
import { configureHostDataDirectory } from "./host-paths.js";
import { createHostSecrets, hostSecretsFileFor } from "./host-secrets.js";
import { createHostSettings } from "./host-settings.js";
import { createHub } from "./hub.js";
import {
  createHostProofSigner,
  loadHostIdentity,
  readHostPrivateKeyPem,
} from "./identity.js";
import { removeKindFolders, sweepKindFolders } from "./managed-folders.js";
import { createRelayRemoteAccess } from "./relay-client.js";
import { createRemoteAccess } from "./remote-access/remote-access.js";
import { createTailscale } from "./remote-access/tailscale.js";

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
 *   diagnosticsEnabled?: boolean,
 *   trackActivity?: boolean,
 *   version?: string | null,
 *   getStateWriter?: () => object,
 *   resolveRemoteHost?: (hostId: string) => { baseUrl: string, token: string } | null,
 *   clientDirectory?: string | null,
 *   tailscale?: ReturnType<typeof createTailscale>,
 *   kind?: string,
 *   onShutdownRequest?: (reason: string) => void,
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
 *   `resolveRemoteHost`: other hosts this one forwards requests to (the
 *   local host, for SSH-host projects); none on a daemon.
 *   `clientDirectory`: the browser client paired devices load (the
 *   renderer build); its remote listener serves it.
 *   `tailscale`: the Tailscale adapter remote access uses (the real CLI by
 *   default).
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
  diagnosticsEnabled = false,
  trackActivity = false,
  version = null,
  getStateWriter,
  resolveRemoteHost,
  clientDirectory = null,
  tailscale = createTailscale(),
  kind = "host",
  onShutdownRequest,
  lockDetails = {},
  remoteOverride = null,
}) {
  configureHostDataDirectory(dataDirectory);
  const databasePath = resolveStateDatabasePath();
  // One host per state database: its catalog has one writer.
  const releaseStateLock = acquireStateLock(databasePath, {
    details: lockDetails,
    kind,
  });
  // Before anything else: a host that cannot say who it is serves nobody.
  const identity = loadHostIdentity(dataDirectory);
  const privateKeyPem = readHostPrivateKeyPem(dataDirectory);
  const signHostProof = createHostProofSigner(dataDirectory);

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

  const hostSocket = createHostSocket();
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
  const catalog = createHostCatalog({
    events: hostSocket.catalog,
    getAwaitingApprovalChatIds: awaitingApprovalChatIds,
    getBusyChatIds: turns.runningChatIds,
    getReader,
    getRunningChatIds: turns.streamingChatIds,
    getWriter,
    onChatsRemoved: ({
      chatCheckpoints = [],
      chatFolders = [],
      kindFolders = [],
    } = {}) => {
      void sweepChatAttachments(catalog);
      // A purged standalone chat takes its folder with it; the sweep then
      // clears any other empty chat folder no Project owns.
      const chatFoldersRemoved = removeChatFolders(chatFolders, {
        claimed: () => catalog.listProjectPaths(),
      });
      void chatFoldersRemoved.then(() => sweepChatFolders(catalog));
      // So does a removed Project of a client's kind.
      const kindFoldersRemoved =
        kindFolders.length > 0
          ? removeKindFolders(kindFolders, {
              claimed: () => catalog.listProjectPaths(),
            })
          : Promise.resolve([]);
      void housekeeping.chatsRemoved(
        chatCheckpoints,
        Promise.all([chatFoldersRemoved, kindFoldersRemoved]).then(
          ([chats, kinds]) => [...chats, ...kinds],
        ),
      );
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
    catalog,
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
  const bots = createBotService({ catalog, turns });
  const botSchedules = createBotScheduler({
    catalog,
    deleteCheckpoints: deleteChatCheckpoints,
    runs: scheduler,
  });
  const delegation = createDelegationService({
    botTools: createBotTools({ catalog, schedules: botSchedules }),
    catalog,
    scheduler,
  });
  scheduler.setDelegation(delegation);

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

  const getHostInfo = () => ({
    ...getHostDescriptor(),
    arch: process.arch,
    pid: process.pid,
    platform: process.platform,
  });

  let server = null;
  let remoteServer = null;
  /** Lazily built Hono app for E2EE relay-tunneled HTTP/SSE requests. */
  let relayApp = null;
  const getRelayApp = () => {
    if (!relayApp) {
      relayApp = new Hono();
      relayApp.use("*", async (c, next) => {
        c.set("principal", LOCAL_PRINCIPAL);
        await next();
      });
      registerHostRoutes(relayApp, services(), {
        remote: true,
        publicOrigins: () => [],
      });
    }
    return relayApp;
  };

  // Outbound E2EE relay access is the default; `--remote-port` override stays
  // available for Hub API / reverse-proxy deployments.
  const remoteAccess = remoteOverride
    ? createRemoteAccess({
        close: async () => {
          const closing = remoteServer;
          remoteServer = null;
          await closing?.close();
        },
        dataDirectory,
        settingsFile:
          path.basename(databasePath) === "dream.db"
            ? path.join(path.dirname(databasePath), "remote-access.json")
            : `${databasePath}.remote-access.json`,
        hostId: () => identity.hostId,
        hostIdentity: getHostDescriptor,
        override: remoteOverride,
        listen: async (options) => {
          if (!server)
            throw new Error("Start the host's local listener first.");
          if (remoteServer) await remoteServer.close();
          remoteServer = null;
          remoteServer = await startRemoteApiServer(services(), {
            clientDirectory,
            ...options,
          });
          return { origins: remoteServer.origins, port: remoteServer.port };
        },
        tailscale,
      })
    : createRelayRemoteAccess({
        settingsFile:
          path.basename(databasePath) === "dream.db"
            ? path.join(path.dirname(databasePath), "relay-access.json")
            : `${databasePath}.relay-access.json`,
        identity,
        privateKeyPem,
        getDescriptor: getHostDescriptor,
        handleHttp: (request) => Promise.resolve(getRelayApp().fetch(request)),
        handleSocket: (socketPath, client) => {
          let view;
          try {
            const url = new URL(
              socketPath.startsWith("/") ? socketPath : `/${socketPath}`,
              "http://dream.local",
            );
            const ticket = url.searchParams.get("ticket");
            if (ticket !== null) {
              const redeemed = socketTickets.redeem(ticket);
              if (!redeemed?.principal) {
                client.close(4401, "Unauthorized");
                return { receive: () => {}, close: () => {} };
              }
              view = grantView(
                kindsView(redeemed.kinds),
                grantOf(redeemed.principal),
              );
            }
          } catch {
            // Fall back to default view for malformed socket paths.
          }
          return hostSocket.connect(client, view ? { view } : undefined);
        },
      });

  /** What both listeners serve, besides their own guards. */
  const services = () => ({
    signHostProof,
    activity,
    auth,
    bots,
    botSchedules,
    onShutdownRequest,
    remoteAccess,
    catalog,
    delegation,
    getHostDescriptor,
    getHostInfo,
    hostSettings,
    hostSocket: { socket: hostSocket, tickets: socketTickets },
    hub,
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
     * terminal, a running turn, a Bot schedule that will run, or (with
     * `trackActivity`) a request still being answered.
     */
    isBusy: () =>
      // Remote access on: paired devices may arrive at any time.
      remoteAccess.status().enabled ||
      hostSocket.getClientCount() > 0 ||
      processSessions.hasActiveSessions() ||
      turns.runningChatIds().length > 0 ||
      botSchedules.hasUpcoming() ||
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
      await scheduler.initialize();
      // Bot schedules run from here on, and their runs queued before a stop
      // go on.
      await botSchedules.start().catch((error) => {
        console.warn("Unable to start the bot scheduler.", error);
      });
      // Removals a previous run could not finish.
      void sweepChatAttachments(catalog);
      void sweepChatFolders(catalog);
      void sweepBotHomes(catalog);
      void sweepKindFolders(catalog);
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
        resolveRemoteHost,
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
      botSchedules.close();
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
