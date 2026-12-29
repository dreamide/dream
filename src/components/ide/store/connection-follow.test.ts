import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import { expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createConnectionRecovery } from "@/lib/connections/recovery";
import { createConnectionSupervisor } from "@/lib/connections/supervisor";
import { DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import { testHost } from "../store/test-host-descriptor";
import { createCatalogActions } from "./catalog-actions";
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

const reattachChatStreams = vi.fn();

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
  reattachChatStreams.mockClear();
  const reads: PromiseWithResolvers<CatalogResponse>[] = [];
  const store = createStore<IdeState>(
    () =>
      ({
        ...registeredMaps,
        activeProjectId: null,
        chats: [],
        closedProjects: [],
        hostAwaitingApprovalChatIds: {},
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
    loadCatalog: () => {
      const read = Promise.withResolvers<CatalogResponse>();
      reads.push(read);
      return read.promise;
    },
    persist: () => {},
    persistence: {
      getLoadedWorkspace: () => ({ workspaceProjects: [] }),
    },
    terminals: { dropProject: async () => {} },
  });
  const supervisor = createConnectionSupervisor();
  supervisor.set("ready");
  const recovery = createConnectionRecovery(supervisor);
  const ready = () => isHostReady(store.getState(), supervisor.get());
  const stop = followConnections(store, hostCatalog.lifecycle, {
    reattach: reattachChatStreams,
    recovery,
  });
  try {
    const event = { reason: "online" as const, hiddenMs: 0 };
    expect(ready()).toBe(false);
    hostCatalog.lifecycle.resume();
    const hydration = hostCatalog.connectionSignal();
    const old = recovery.resume(event);
    await vi.waitFor(() => expect(reads).toHaveLength(1));
    const fresh = recovery.resume(event);
    await vi.waitFor(() => expect(reads).toHaveLength(2));
    const catalog = (name: string) =>
      ({
        chats: [],
        host: testHost,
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
    expect(reattachChatStreams).toHaveBeenCalledExactlyOnceWith();
    supervisor.set("reconnecting");
    expect(hostCatalog.lifecycle.hasBaseline()).toBe(true);
    supervisor.set("ready");
    expect(ready()).toBe(false);
    await vi.waitFor(() => expect(reads).toHaveLength(3));
    reads[2].reject(new Error("Catalog unavailable"));
    await vi.waitFor(() =>
      expect(store.getState().homeCatalog.error).toBe("Catalog unavailable"),
    );
    expect(ready()).toBe(false);
    expect(reattachChatStreams).toHaveBeenCalledTimes(1);
    const retry = recovery.replace();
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
