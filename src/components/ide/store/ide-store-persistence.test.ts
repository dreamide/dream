import { encodePersistedState } from "@dream/desktop-shared/persisted-state-codec.js";
import type { CatalogResponse } from "@dream/protocol/types/catalog.js";
import { describe, expect, test, vi } from "vitest";
import {
  applyWorkspaceChanges,
  emptyStoredWorkspace,
  mergeBrowserChanges,
  type StoredWorkspace,
  type WorkspaceBaseline,
  type WorkspaceStorage,
  workspaceFromStored,
} from "@/lib/connections/workspace-storage";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type {
  PersistedIdeState,
  PersistedWorkspace,
  ProjectConfig,
  WorkspaceChanges,
} from "@/types/ide";
import {
  createWorkspacePersistence,
  encodeIdeWorkspace,
} from "./ide-store-persistence";
import type { IdeState } from "./ide-store-types";
import { isPeerSharedConfigKey, mergePeerWorkspace } from "./workspace-peers";

const LOCAL = new Set(["local"]);

const makeProject = (name: string, overrides: Partial<ProjectConfig> = {}) => ({
  ...createProjectConfig(`/work/${name}`, DEFAULT_SETTINGS),
  ...overrides,
});

const makeEncoded = (
  projects: ProjectConfig[],
  patch: Partial<PersistedIdeState> = {},
): PersistedIdeState =>
  encodePersistedState({
    activeBrowserTabIdByProject: {},
    activeProjectId: projects[0]?.id ?? null,
    appView: "code",
    browserTabsByProject: {},
    chats: [],
    chatSort: "recent",
    closedProjects: [],
    hostConnections: [],
    messagesByChatId: {},
    projects,
    savedPrompts: [],
    settings: DEFAULT_SETTINGS,
    ...patch,
  }) as PersistedIdeState;

function createMemoryWorkspaceStorage(initial?: StoredWorkspace) {
  let stored: StoredWorkspace = initial ?? emptyStoredWorkspace();
  const listeners = new Set<() => void>();
  const writes: Array<{
    changes: WorkspaceChanges;
    previous?: WorkspaceBaseline;
  }> = [];
  let nextResult: (() => Promise<boolean> | boolean) | null = null;

  const storage: WorkspaceStorage = {
    async load() {
      return workspaceFromStored(stored);
    },
    async saveChanges(changes, previous) {
      writes.push({ changes, previous });
      if (nextResult) {
        const run = nextResult;
        nextResult = null;
        const ok = await run();
        if (!ok) return false;
      }
      stored = applyWorkspaceChanges(
        stored,
        mergeBrowserChanges(stored, changes, previous),
      );
      return true;
    },
    subscribe(notify) {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    async clear() {
      stored = emptyStoredWorkspace();
    },
  };

  return {
    storage,
    writes,
    failNext(result: () => Promise<boolean> | boolean) {
      nextResult = result;
    },
    writeFromPeer(changes: WorkspaceChanges) {
      stored = applyWorkspaceChanges(stored, changes);
      for (const listener of listeners) listener();
    },
    getStored: () => stored,
  };
}

function createFakeTimers() {
  let nextId = 1;
  const scheduled = new Map<number, { fn: () => void; ms: number }>();
  return {
    timers: {
      setTimeout(fn: () => void, ms: number) {
        const id = nextId++;
        scheduled.set(id, { fn, ms });
        return id as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimeout(id: ReturnType<typeof setTimeout>) {
        scheduled.delete(id as unknown as number);
      },
    },
    pending: () => [...scheduled.values()],
    runAll() {
      const entries = [...scheduled.entries()];
      scheduled.clear();
      for (const [, entry] of entries) entry.fn();
    },
  };
}

describe("createWorkspacePersistence", () => {
  test.each([
    "superseded",
    "incompatible",
  ])("does not merge a %s startup catalog", async (reason) => {
    const controller = new AbortController();
    const set = vi.fn();
    const persistence = createWorkspacePersistence({
      getPlatform: () => ({
        desktop: null,
        homeLabel: "Home",
        homeRoute: { id: "local", kind: "local" },
        kind: "desktop",
        workspace: createMemoryWorkspaceStorage().storage,
      }),
      supervisor: { get: vi.fn(), set },
      loadCatalog: async () => {
        if (reason === "superseded") controller.abort();
        return {
          projects: [makeProject("refused")],
          chats: [],
          host: { hostProtocolVersion: 99999 },
        } as unknown as CatalogResponse;
      },
    });
    const loaded = await persistence.load(controller.signal);
    expect(loaded.workspaceLoaded).toBe(true);
    expect(loaded.homeCatalog).toBeNull();
    expect(loaded.state.projects).toHaveLength(0);
    expect(loaded.state.closedProjects).toHaveLength(0);
    expect(set).toHaveBeenCalledTimes(reason === "superseded" ? 0 : 1);
    persistence.dispose();
  });
  test("retries when saveChanges returns false and coalesces concurrent edits", async () => {
    const project = makeProject("alpha");
    const mem = createMemoryWorkspaceStorage();
    const fakeTimers = createFakeTimers();
    const catalog: CatalogResponse = {
      chats: [],
      projects: [{ id: project.id, name: project.name, path: project.path }],
    };

    const persistence = createWorkspacePersistence({
      getPlatform: () => ({
        desktop: null,
        homeLabel: "This computer",
        homeRoute: {
          id: "origin",
          kind: "origin",
          origin: "https://dream.test",
        },
        kind: "web",
        workspace: mem.storage,
      }),
      loadCatalog: async () => catalog,
      onPageShow: () => () => {},
      retryBaseMs: 50,
      timers: fakeTimers.timers,
    });

    const loaded = await persistence.load();
    expect(loaded.workspaceLoaded).toBe(true);

    // First write returns false (refused) -> should schedule retry and keep baseline intact.
    mem.failNext(() => false);
    persistence.save(makeEncoded([project], { chatSort: "titleAsc" }), {
      hostIds: LOCAL,
      rows: true,
    });
    await persistence.flushPending();
    expect(mem.writes).toHaveLength(1);
    expect(mem.getStored().config.chatSort).toBeUndefined();
    expect(fakeTimers.pending()).toHaveLength(1);
    expect(fakeTimers.pending()[0].ms).toBe(50);

    // A config-only edit arriving before retry must preserve the pending row write.
    persistence.save(makeEncoded([project], { chatSort: "createdAsc" }), {
      hostIds: LOCAL,
      rows: false,
    });
    await persistence.flushPending();
    expect(mem.writes).toHaveLength(2);
    expect(mem.getStored().config.chatSort).toBe("createdAsc");
    expect(mem.getStored().rows.map((r) => r.projectId)).toEqual([project.id]);
    persistence.dispose();
  });

  test("shared-key filter excludes host-owned settings consistently during peer sync", () => {
    expect(isPeerSharedConfigKey("chatSort")).toBe(true);
    expect(isPeerSharedConfigKey("settings.theme")).toBe(true);
    expect(isPeerSharedConfigKey("settings.defaultModel")).toBe(false);
    expect(isPeerSharedConfigKey("settings.mcpServers")).toBe(false);
    expect(isPeerSharedConfigKey("settings.sshHosts")).toBe(false);
  });

  test("peer sync and late-catalog peer rows rebase without echoing back to storage", async () => {
    const existing = makeProject("existing");
    const late = makeProject("late");
    const mem = createMemoryWorkspaceStorage();
    const fakeTimers = createFakeTimers();

    const persistence = createWorkspacePersistence({
      getPlatform: () => ({
        desktop: null,
        homeLabel: "This computer",
        homeRoute: {
          id: "origin",
          kind: "origin",
          origin: "https://dream.test",
        },
        kind: "web",
        workspace: mem.storage,
      }),
      loadCatalog: async () => ({
        chats: [],
        projects: [
          { id: existing.id, name: existing.name, path: existing.path },
        ],
      }),
      onPageShow: () => () => {},
      timers: fakeTimers.timers,
    });

    const loaded = await persistence.load();
    let state = {
      ...loaded.state,
      chats: [],
      projects: [existing],
      closedProjects: [],
      activeProjectId: existing.id,
      activeBrowserTabIdByProject: {},
      browserTabsByProject: {},
      projectTerminalSessionIds: {},
      hostConnections: [],
    } as unknown as IdeState;

    // Persist the initial baseline before peer updates arrive.
    persistence.save(encodeIdeWorkspace(state, true), {
      hostIds: LOCAL,
      rows: true,
    });
    await persistence.flushPending();

    const applyPeer = vi.fn((peer: PersistedWorkspace) => {
      const patch = mergePeerWorkspace(state, peer, () => false);
      if (!patch) return undefined;
      state = { ...state, ...patch };
      return encodeIdeWorkspace(state, true);
    });

    const stop = persistence.followPeers(
      () => {},
      () => false,
      applyPeer,
    );
    await Promise.resolve();

    // Peer opens `late` (which this tab does not have in its catalog yet)
    // and changes chatSort.
    mem.writeFromPeer({
      config: { chatSort: "titleAsc" },
      upsertRows: [
        {
          hostId: "local",
          lastUsedAt: "2026-01-01T00:00:00.000Z",
          projectId: late.id,
          snapshot: {},
          sortOrder: 1,
          status: "open",
          ui: { ...late.ui, rightPanelOpen: true, rightPanelView: "files" },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 10));
    expect(state.chatSort).toBe("titleAsc");

    // Saving immediately after peer sync should NOT echo chatSort back.
    const writesBefore = mem.writes.length;
    persistence.save(encodeIdeWorkspace(state, false), {
      hostIds: LOCAL,
      rows: false,
    });
    await persistence.flushPending();
    expect(mem.writes).toHaveLength(writesBefore);

    // Now the late project arrives in the catalog as closed, and peer row adopts it open.
    const priorIds = new Set([existing.id]);
    state = { ...state, closedProjects: [late] };
    const adopted = persistence.applyPeerRowsForNewProjects({
      applyPatch: (patch) => {
        state = { ...state, ...patch };
      },
      getState: () => state,
      hostId: "local",
      priorProjectIds: priorIds,
    });
    expect(adopted).toBe(true);
    expect(state.projects.some((p) => p.id === late.id)).toBe(true);

    // Rebased! Saving rows now must not echo the peer's open row for `late` back.
    persistence.save(encodeIdeWorkspace(state, true), {
      hostIds: LOCAL,
      rows: true,
    });
    await persistence.flushPending();
    const echoedLate = mem.writes
      .slice(writesBefore)
      .some((w) =>
        w.changes.upsertRows?.some((row) => row.projectId === late.id),
      );
    expect(echoedLate).toBe(false);

    stop?.();
    persistence.dispose();
  });
});

test("close waits for delayed storage, retries a refusal, and reports persistent failure", async () => {
  const mem = createMemoryWorkspaceStorage();
  const fake = createFakeTimers();
  const p = createWorkspacePersistence({
    getPlatform: () => ({
      desktop: null,
      homeLabel: "Local",
      homeRoute: { id: "origin", kind: "origin", origin: "https://dream.test" },
      kind: "web",
      workspace: mem.storage,
    }),
    loadCatalog: async () => ({ chats: [], projects: [] }),
    timers: fake.timers,
  });
  await p.load();
  const save = (chatSort: "titleAsc" | "createdAsc") =>
    p.save(makeEncoded([], { chatSort }), { hostIds: LOCAL, rows: false });
  let release!: (ok: boolean) => void;
  mem.failNext(
    () =>
      new Promise<boolean>((resolve) => {
        release = resolve;
      }),
  );
  save("titleAsc");
  const closing = p.flushForClose();
  save("createdAsc");
  release(false);
  expect(await closing).toBe(true);
  expect(mem.getStored().config.chatSort).toBe("createdAsc");
  expect(fake.pending()).toHaveLength(0);
  mem.failNext(() => false);
  save("titleAsc");
  await p.flushPending();
  mem.failNext(() => false);
  expect(await p.flushForClose()).toBe(false);
  expect(mem.getStored().config.chatSort).toBe("createdAsc");
  expect(await p.flushForClose()).toBe(true);
  expect(mem.getStored().config.chatSort).toBe("titleAsc");
  p.dispose();
});
