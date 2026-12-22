import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import { expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createConnectionRecovery } from "@/lib/connections/recovery";
import { createConnectionSupervisor } from "@/lib/connections/supervisor";
import { DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import { reattachChatStreams } from "../chat/chat-runtime";
import {
  createCatalogActions,
  type HostCatalogLifecycle,
  HostIdentityError,
} from "./catalog-actions";
import { followConnections } from "./connection-follow";
import { isHostReady } from "./host-reach";
import type { IdeState } from "./ide-store-types";
import {
  BROWSER_TAB_KEYED_STATE,
  CHAT_KEYED_STATE,
  PROJECT_KEYED_PERSISTED_STATE,
  PROJECT_KEYED_RUNTIME_STATE,
  TERMINAL_SESSION_KEYED_STATE,
} from "./project-runtime-state";

vi.mock("../chat/chat-runtime", () => ({ reattachChatStreams: vi.fn() }));

const registeredMaps = Object.fromEntries(
  [
    ...BROWSER_TAB_KEYED_STATE,
    ...CHAT_KEYED_STATE,
    ...PROJECT_KEYED_PERSISTED_STATE,
    ...PROJECT_KEYED_RUNTIME_STATE,
    ...TERMINAL_SESSION_KEYED_STATE,
  ].map((key) => [key, {}]),
);

test("recovery rejects a delayed old catalog through the production catalog lifecycle", async () => {
  vi.mocked(reattachChatStreams).mockClear();
  const reads: PromiseWithResolvers<CatalogResponse>[] = [];
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: null,
        chats: [],
        closedProjects: [],
        hostAwaitingApprovalChatIds: {},
        hostConnections: [],
        hostRunningChatIds: {},
        hosts: {},
        homeCatalog: { loaded: false, error: null },
        messagesByChatId: {},
        projects: [],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
      }) as unknown as IdeState,
  );
  const hostCatalog = createCatalogActions(store.setState, store.getState, {
    getPlatform: () => ({
      homeLabel: "Local",
      homeRoute: { id: "local", kind: "local" },
    }),
    loadCatalog: () => {
      const read = Promise.withResolvers<CatalogResponse>();
      reads.push(read);
      return read.promise;
    },
    persist: () => {},
    persistence: {
      applyPeerRowsForNewProjects: () => false,
      getLoadedWorkspace: () => ({ workspaceProjects: [] }),
    },
    terminals: { dropProject: async () => {} },
  });
  const supervisor = createConnectionSupervisor();
  supervisor.set("local", "ready");
  const recovery = createConnectionRecovery(supervisor);
  const ready = () =>
    isHostReady(store.getState(), "local", supervisor.get("local"));
  const stop = followConnections(store, hostCatalog.lifecycle, { recovery });
  try {
    const event = { reason: "online" as const, hiddenMs: 0 };
    expect(ready()).toBe(false);
    hostCatalog.lifecycle.resume("local");
    const hydration = hostCatalog.connectionSignal("local");
    const old = recovery.resume(event);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const fresh = recovery.resume(event);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    const catalog = (name: string) =>
      ({
        chats: [],
        projects: [{ id: "p", name, path: `/work/${name}` }],
        runningChatIds: [],
      }) as unknown as CatalogResponse;
    hostCatalog.acceptHomeCatalog(catalog("Superseded startup"), hydration);
    expect(ready()).toBe(false);
    reads[0].resolve(catalog("Old"));
    await old;
    expect(ready()).toBe(false);
    reads[1].resolve(catalog("Fresh"));
    await fresh;
    expect(ready()).toBe(true);
    expect(
      [...store.getState().projects, ...store.getState().closedProjects].map(
        (p) => p.name,
      ),
    ).toEqual(["Fresh"]);
    expect(reattachChatStreams).toHaveBeenCalledExactlyOnceWith("local");
    supervisor.set("local", "reconnecting");
    expect(hostCatalog.lifecycle.hasBaseline("local")).toBe(true);
    supervisor.set("local", "ready");
    expect(ready()).toBe(false);
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    reads[2].reject(new Error("Catalog unavailable"));
    await vi.waitFor(() =>
      expect(store.getState().homeCatalog.error).toBe("Catalog unavailable"),
    );
    expect(ready()).toBe(false);
    expect(reattachChatStreams).toHaveBeenCalledTimes(1);
    const retry = recovery.replace("local");
    await vi.waitFor(() => expect(reads).toHaveLength(4));
    reads[3].resolve(catalog("Current"));
    await retry;
    expect(ready()).toBe(true);
    expect(reattachChatStreams).toHaveBeenCalledTimes(2);
  } finally {
    stop();
    recovery.dispose();
  }
});

test("a drop-and-reconnect marks the host stale and recovers once while skipping hosts actively connecting", async () => {
  vi.mocked(reattachChatStreams).mockClear();
  const refresh = vi.fn(async () => {});
  const store = createStore<IdeState>(
    () =>
      ({
        stateHydrated: true,
        hosts: {
          box: { error: null, loaded: true, state: "connected" },
        },
        hostConnections: [],
        settings: DEFAULT_SETTINGS,
        projects: [],
        closedProjects: [],
        chats: [],
      }) as unknown as IdeState,
  );
  const catalogs = {
    accept: vi.fn(),
    forget: vi.fn(),
    hasBaseline: vi.fn(() => false),
    read: vi.fn(),
    refresh,
    resume: vi.fn(),
    setIdentityRefusedHandler: vi.fn(),
    suspend: vi.fn(),
  } as unknown as HostCatalogLifecycle;
  const supervisor = createConnectionSupervisor();
  const recovery = createConnectionRecovery(supervisor);
  let activeConnect = false;
  const stop = followConnections(store, catalogs, {
    isConnecting: (hostId) => activeConnect && hostId === "box",
    recovery,
  });
  try {
    supervisor.set("box", "reconnecting");
    supervisor.set("box", "ready");
    await vi.waitFor(() =>
      expect(reattachChatStreams).toHaveBeenCalledExactlyOnceWith("box"),
    );
    expect(refresh).toHaveBeenCalledTimes(1);

    refresh.mockClear();
    activeConnect = true;
    supervisor.set("box", "offline");
    supervisor.set("box", "ready");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(refresh).not.toHaveBeenCalled();
    recovery.markFresh("box");
    activeConnect = false;
    supervisor.set("box", "ready");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    stop();
    recovery.dispose();
  }
});

test("an identity error during remote host reconnect recovery invokes refuse", async () => {
  const identityError = new HostIdentityError("Different host answered.");
  const refuse = vi.fn(async () => {});
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        stateHydrated: true,
        hosts: {
          box: { error: null, loaded: true, state: "connected" },
        },
        hostConnections: [],
        settings: DEFAULT_SETTINGS,
        projects: [],
        closedProjects: [],
        chats: [],
      }) as unknown as IdeState,
  );
  const hostCatalog = createCatalogActions(store.setState, store.getState, {
    getPlatform: () => ({
      homeLabel: "Local",
      homeRoute: { id: "local", kind: "local" },
    }),
    loadCatalog: async () => {
      throw identityError;
    },
    persist: () => {},
    persistence: {
      applyPeerRowsForNewProjects: () => false,
      getLoadedWorkspace: () => ({ workspaceProjects: [] }),
    },
    terminals: { dropProject: async () => {} },
  });
  const supervisor = createConnectionSupervisor();
  const recovery = createConnectionRecovery(supervisor);
  const stop = followConnections(store, hostCatalog.lifecycle, {
    recovery,
    refuse,
  });
  try {
    supervisor.set("box", "reconnecting");
    supervisor.set("box", "ready");
    await vi.waitFor(() =>
      expect(refuse).toHaveBeenCalledExactlyOnceWith("box", identityError),
    );
  } finally {
    stop();
    recovery.dispose();
  }
});
