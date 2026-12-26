import { afterEach, expect, test, vi } from "vitest";
import { createStore, type StoreApi } from "zustand/vanilla";
import { connectionSupervisor } from "@/lib/connections/runtime";
import {
  createChatConfig,
  createProjectConfig,
  DEFAULT_SETTINGS,
} from "@/lib/ide-defaults";
import type { SavedHostConnection } from "@/types/ide";
import { createCatalogActions, HostIdentityError } from "./catalog-actions";
import {
  HUB_API_CAPABILITY,
  hostHasCapability,
  rememberHostCapabilities,
} from "./host-capabilities";
import {
  createHostSettingsActions,
  HOST_SETTINGS_CAPABILITY,
} from "./host-settings-sync";
import type { IdeState } from "./ide-store-types";
import {
  BROWSER_TAB_KEYED_STATE,
  CHAT_KEYED_STATE,
  PROJECT_KEYED_PERSISTED_STATE,
  PROJECT_KEYED_RUNTIME_STATE,
  TERMINAL_SESSION_KEYED_STATE,
} from "./project-runtime-state";
import {
  createSavedHostConnectionEdits,
  forgetHostRuntime,
} from "./saved-host-connection-edits";
import { createTerminalSessionOwner } from "./terminal-actions";

const desktop = vi.hoisted(() => ({
  connectHost: vi.fn(async () => ({})),
  disconnectHost: vi.fn(async () => true),
  forgetHostCredential: vi.fn(async () => true),
}));

vi.mock("@/lib/electron", () => ({
  getDesktopApi: () => desktop,
}));

afterEach(() => {
  desktop.connectHost.mockClear();
  desktop.disconnectHost.mockClear();
  desktop.forgetHostCredential.mockClear();
  forgetHostRuntime("m1");
  forgetHostRuntime("ssh-conn");
});

const createTestHarness = (initial: Partial<IdeState> = {}) => {
  const registeredMaps = Object.fromEntries(
    [
      ...BROWSER_TAB_KEYED_STATE,
      ...CHAT_KEYED_STATE,
      ...PROJECT_KEYED_PERSISTED_STATE,
      ...PROJECT_KEYED_RUNTIME_STATE,
      ...TERMINAL_SESSION_KEYED_STATE,
    ].map((key) => [key, {}]),
  );
  const persist = vi.fn();
  const reconnect = vi.fn(async () => true);
  const invalidateConnection = vi.fn();
  const store: StoreApi<IdeState> = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeHostId: "local",
        activeProjectId: null,
        chats: [],
        closedProjects: [],
        hostAwaitingApprovalChatIds: {},
        hostConnections: [],
        hostRunningChatIds: {},
        hosts: {},
        projects: [],
        setSettings: (
          updater: (settings: IdeState["settings"]) => IdeState["settings"],
        ): void => {
          store.setState({ settings: updater(store.getState().settings) });
        },
        settings: { ...DEFAULT_SETTINGS, sshHosts: [] },
        ...initial,
      }) as unknown as IdeState,
  );
  const terminals = createTerminalSessionOwner(store.setState, store.getState);
  const hostCatalog = createCatalogActions(store.setState, store.getState, {
    persist,
    terminals,
  });
  const edits = createSavedHostConnectionEdits(store.setState, store.getState, {
    catalogs: hostCatalog.lifecycle,
    invalidateConnection,
    persist,
    reconnect,
    terminals,
  });
  return {
    edits,
    hostCatalog,
    invalidateConnection,
    persist,
    reconnect,
    store,
  };
};

const machine = {
  fingerprint: "SHA256:fp-m1",
  id: "m1",
  name: "Office Linux",
  publicKey: "pub-m1",
};

test("upsertRelayHost persists a new relay connection, merges onto an existing hostId, and rejects fingerprint mismatch", () => {
  const { edits, persist, store } = createTestHarness();

  const createdId = edits.actions.upsertRelayHost(
    machine,
    "https://relay.example.com",
  );
  expect(createdId).toBe("m1");
  expect(persist).toHaveBeenCalledTimes(1);
  expect(store.getState().hostConnections).toMatchObject([
    {
      fingerprint: "SHA256:fp-m1",
      hostId: "m1",
      id: "m1",
      label: "Office Linux",
      routes: [
        {
          fingerprint: "SHA256:fp-m1",
          id: "relay:m1",
          kind: "relay",
          machineId: "m1",
          publicKey: "pub-m1",
          relayUrl: "https://relay.example.com",
        },
      ],
    },
  ]);

  // Fingerprint mismatch is refused with HostIdentityError.
  expect(() =>
    edits.actions.upsertRelayHost(
      { ...machine, fingerprint: "SHA256:different" },
      "https://relay.example.com",
    ),
  ).toThrow(HostIdentityError);

  // Updating an existing SSH connection with the same hostId appends the relay route.
  const sshSaved: SavedHostConnection = {
    fingerprint: "SHA256:fp-m1",
    hostId: "m1",
    id: "ssh-conn",
    routes: [{ id: "ssh:s1", kind: "ssh", sshHostId: "s1" }],
    verifiedAt: null,
    version: 1,
  };
  store.setState({ hostConnections: [sshSaved] });
  const mergedId = edits.actions.upsertRelayHost(
    machine,
    "https://relay.example.com",
  );
  expect(mergedId).toBe("ssh-conn");
  expect(store.getState().hostConnections[0]?.routes).toHaveLength(2);
});

test("removeRelayHost removes relay-only connections and clears capabilities, baselines, projects, and supervisor", async () => {
  const local = createProjectConfig("/local", DEFAULT_SETTINGS);
  const localChat = createChatConfig(local, { title: "Local" });
  const remote = {
    ...createProjectConfig("/remote", DEFAULT_SETTINGS),
    hostId: "m1",
  };
  const remoteChat = createChatConfig(remote, { title: "Remote" });
  const { edits, hostCatalog, persist, store } = createTestHarness({
    activeHostId: "m1",
    activeProjectId: remote.id,
    chats: [localChat, remoteChat],
    hosts: { m1: { error: null, loaded: true, state: "connected" } },
    projects: [
      { ...local, ui: { ...local.ui, activeChatId: localChat.id } },
      { ...remote, ui: { ...remote.ui, activeChatId: remoteChat.id } },
    ],
  });

  edits.actions.upsertRelayHost(machine, "https://relay.example.com");
  rememberHostCapabilities("m1", [HUB_API_CAPABILITY]);
  hostCatalog.baselines.adopt("m1", {
    chats: [],
    closedProjects: [],
    projects: [],
  });
  connectionSupervisor.set("m1", "ready");
  persist.mockClear();

  await edits.actions.removeRelayHost("m1");

  expect(desktop.disconnectHost).toHaveBeenCalledWith("m1");
  expect(store.getState().hostConnections).toEqual([]);
  expect(store.getState().hosts).toEqual({});
  expect(store.getState().projects.map((p) => p.id)).toEqual([local.id]);
  expect(store.getState().activeHostId).toBe("local");
  expect(hostHasCapability("m1", HUB_API_CAPABILITY)).toBe(false);
  expect(hostCatalog.baselines.hasBaseline("m1")).toBe(false);
  expect(persist).toHaveBeenCalled();
});

test("a late preference read cannot restore a forgotten Host's defaults", async () => {
  const { edits, hostCatalog, store } = createTestHarness({
    remoteSettings: {},
  });
  const add = () => {
    edits.actions.upsertRelayHost(machine, "https://relay.example.com");
    hostCatalog.lifecycle.resume("m1");
    rememberHostCapabilities("m1", [HOST_SETTINGS_CAPABILITY]);
  };
  const response = {
    initialized: true,
    settings: { defaultPermissionMode: "full-access" },
    mcpServers: [],
  };
  const late = Promise.withResolvers<typeof response>();
  const settings = createHostSettingsActions(store.setState, store.getState, {
    connectionSignal: hostCatalog.connectionSignal,
    api: {
      hostSettings: vi
        .fn()
        .mockResolvedValueOnce(response)
        .mockReturnValueOnce(late.promise)
        .mockRejectedValueOnce(new Error("offline")),
      updateHostSettings: vi.fn(),
    },
  });
  add();
  await settings.refreshRemoteSettings("m1");
  expect(
    store.getState().remoteSettings.m1.overrides.defaultPermissionMode,
  ).toBe("full-access");
  const pending = settings.refreshRemoteSettings("m1");
  await edits.actions.removeRelayHost("m1");
  expect(store.getState().remoteSettings.m1).toBeUndefined();
  await pending;
  late.resolve(response);
  await Promise.resolve();
  expect(store.getState().remoteSettings.m1).toBeUndefined();
  add();
  await settings.refreshRemoteSettings("m1");
  expect(
    store.getState().remoteSettings.m1.overrides.defaultPermissionMode,
  ).toBe("ask");
});

test("removeRelayHost removes only the relay route when an SSH route remains on the same connection", async () => {
  const sshSaved: SavedHostConnection = {
    fingerprint: "SHA256:fp-m1",
    hostId: "m1",
    id: "ssh-conn",
    routes: [
      { id: "ssh:s1", kind: "ssh", sshHostId: "s1" },
      {
        fingerprint: "SHA256:fp-m1",
        id: "relay:m1",
        kind: "relay",
        machineId: "m1",
        publicKey: "pub-m1",
        relayUrl: "https://relay.example.com",
      },
    ],
    verifiedAt: null,
    version: 1,
  };
  const { edits, store } = createTestHarness({
    hostConnections: [sshSaved],
    hosts: { "ssh-conn": { error: null, loaded: true, state: "disconnected" } },
  });

  await edits.actions.removeRelayHost("m1");

  expect(store.getState().hostConnections).toHaveLength(1);
  expect(store.getState().hostConnections[0]?.routes).toEqual([
    { id: "ssh:s1", kind: "ssh", sshHostId: "s1" },
  ]);
  expect(desktop.disconnectHost).not.toHaveBeenCalled();
});
