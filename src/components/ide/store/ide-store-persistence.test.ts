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
  ProjectConfig,
  WorkspaceChanges,
} from "@/types/ide";
import { createWorkspacePersistence } from "./ide-store-persistence";

const _LOCAL = new Set(["local"]);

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
        kind: "desktop",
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
      hasBaseline: true,
      rows: true,
    });
    await persistence.flushPending();
    expect(mem.writes).toHaveLength(1);
    expect(mem.getStored().config.chatSort).toBeUndefined();
    expect(fakeTimers.pending()).toHaveLength(1);
    expect(fakeTimers.pending()[0].ms).toBe(50);

    // A config-only edit arriving before retry must preserve the pending row write.
    persistence.save(makeEncoded([project], { chatSort: "createdAsc" }), {
      hasBaseline: true,
      rows: false,
    });
    await persistence.flushPending();
    expect(mem.writes).toHaveLength(2);
    expect(mem.getStored().config.chatSort).toBe("createdAsc");
    expect(mem.getStored().rows.map((r) => r.projectId)).toEqual([project.id]);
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
      kind: "desktop",
      workspace: mem.storage,
    }),
    loadCatalog: async () => ({ chats: [], projects: [] }),
    timers: fake.timers,
  });
  await p.load();
  const save = (chatSort: "titleAsc" | "createdAsc") =>
    p.save(makeEncoded([], { chatSort }), { hasBaseline: true, rows: false });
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
