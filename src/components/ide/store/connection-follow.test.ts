import { expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createConnectionRecovery } from "@/lib/connections/recovery";
import { createConnectionSupervisor } from "@/lib/connections/supervisor";
import { DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import { reattachChatStreams } from "../chat/chat-runtime";
import { followConnections } from "./connection-follow";
import {
  createHostCatalogLifecycle,
  type HostCatalogLifecycle,
  HostIdentityError,
} from "./host-catalog-lifecycle";
import { loadCatalog } from "./ide-store-persistence";
import type { IdeState } from "./ide-store-types";

vi.mock("../chat/chat-runtime", () => ({ reattachChatStreams: vi.fn() }));
// No host has a baseline here, so a refresh loads afresh; only the read is
// replaced.
vi.mock("./ide-store-persistence", () => ({
  loadCatalog: vi.fn(),
}));
vi.mock("@/lib/connections/platform", () => ({
  getClientPlatform: () => ({
    homeRoute: { id: "local", kind: "local" },
    homeLabel: "Local",
  }),
}));

test("recovery rejects a delayed old catalog through the production catalog lifecycle", async () => {
  const reads: Array<(value: Awaited<ReturnType<typeof loadCatalog>>) => void> =
    [];
  vi.mocked(loadCatalog).mockImplementation(
    () =>
      new Promise((resolve) => {
        reads.push(resolve);
      }),
  );
  const accepted: string[] = [];
  const store = createStore<IdeState>(
    () =>
      ({
        stateHydrated: true,
        hosts: {},
        hostConnections: [],
        settings: DEFAULT_SETTINGS,
        projects: [],
        closedProjects: [],
        chats: [],
      }) as unknown as IdeState,
  );
  const catalogs: HostCatalogLifecycle = createHostCatalogLifecycle(
    store.setState,
    store.getState,
    {
      load: (hostId) =>
        catalogs.read(hostId, (catalog) => {
          accepted.push(String(catalog.projects[0].name));
        }),
      reload: async () => {
        throw new Error("No host has a baseline here.");
      },
    },
  );
  const recovery = createConnectionRecovery(createConnectionSupervisor());
  const stop = followConnections(store, catalogs, { recovery });
  try {
    const event = { reason: "online" as const, hiddenMs: 0 };
    const old = recovery.resume(event);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const fresh = recovery.resume(event);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    const catalog = (name: string) =>
      ({
        projects: [{ id: "p", name }],
        chats: [],
        runningChatIds: [],
      }) as unknown as Awaited<ReturnType<typeof loadCatalog>>;
    reads[1](catalog("Fresh"));
    await fresh;
    reads[0](catalog("Old"));
    await old;
    expect(accepted).toEqual(["Fresh"]);
    expect(reattachChatStreams).toHaveBeenCalledExactlyOnceWith("local");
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
    read: vi.fn(),
    refresh,
    resume: vi.fn(),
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
    // Drop marks the host stale, and returning to ready triggers one recovery
    // (catalog refresh + stream reattach).
    supervisor.set("box", "reconnecting");
    supervisor.set("box", "ready");
    await vi.waitFor(() =>
      expect(reattachChatStreams).toHaveBeenCalledExactlyOnceWith("box"),
    );
    expect(refresh).toHaveBeenCalledTimes(1);

    // While an explicit connectHost owns `box`, supervisor becoming ready does
    // not fire a competing recovery, and markFresh clears the stale flag.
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
    read: vi.fn(),
    refresh: vi.fn(async () => {
      throw identityError;
    }),
    resume: vi.fn(),
    suspend: vi.fn(),
  } as unknown as HostCatalogLifecycle;
  const supervisor = createConnectionSupervisor();
  const recovery = createConnectionRecovery(supervisor);
  const stop = followConnections(store, catalogs, { recovery, refuse });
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
