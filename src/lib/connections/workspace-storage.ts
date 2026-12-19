/**
 * Where a client keeps its own workspace: config (top-level fields and
 * settings), saved prompts and its workspace rows. Never a host's catalog.
 *
 *   desktop   the Electron main process, over IPC (its SQLite database)
 *   browser   IndexedDB, in this origin, one database per client profile
 *
 * Both take the same change sets (store/workspace-save.ts) and give back
 * the same raw PersistedWorkspace, so the codec and the save rules are
 * written once. `applyWorkspaceChanges` is what the main process's SQL
 * does (electron/persisted-state.js), on a plain object.
 */

import { stateFromConfig } from "@dream/desktop-shared/persisted-state-codec.js";
import type {
  DesktopApi,
  PersistedWorkspace,
  PersistedWorkspaceProject,
  SavedPrompt,
  WorkspaceChanges,
} from "@/types/ide";

export interface WorkspaceStorage {
  /** The workspace as stored, after every save that resolved before it. */
  load(): Promise<PersistedWorkspace>;
  /** Writes one change set; resolves once it is stored. */
  saveChanges(
    changes: WorkspaceChanges,
    previous?: WorkspaceBaseline,
  ): Promise<boolean>;
  /** A peer committed to this same browser profile. Read the durable state. */
  subscribe?(notify: () => void): () => void;
  /** Removes everything this client stored (a forgotten connection). */
  clear(): Promise<void>;
}

/**
 * Storage-neutral snapshot of what this client last saw stored, used by
 * multi-tab browser storage to merge concurrent row and prompt edits.
 */
export interface WorkspaceBaseline {
  rows: readonly PersistedWorkspaceProject[];
  savedPrompts: readonly SavedPrompt[];
}

/** The stored form: what the main process keeps in its tables. */
export interface StoredWorkspace {
  config: Record<string, unknown>;
  savedPrompts: SavedPrompt[];
  rows: PersistedWorkspaceProject[];
}

export const emptyStoredWorkspace = (): StoredWorkspace => ({
  config: {},
  rows: [],
  savedPrompts: [],
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isRow = (row: unknown): row is PersistedWorkspaceProject =>
  isRecord(row) &&
  typeof row.hostId === "string" &&
  typeof row.projectId === "string";

const rowKey = (row: { hostId: string; projectId: string }) =>
  `${row.hostId}\u0000${row.projectId}`;

/**
 * `stored` with `changes` applied, as the main process applies them:
 * config keys replaced, saved prompts replaced whole (keeping each one's
 * first `createdAt`), rows upserted, moved (status and place only) and
 * removed. A move for a row that does not exist inserts it, as SQL does.
 */
export const applyWorkspaceChanges = (
  stored: StoredWorkspace,
  changes: WorkspaceChanges,
): StoredWorkspace => {
  const config = { ...stored.config, ...(changes.config ?? {}) };

  let savedPrompts = stored.savedPrompts;
  if (Array.isArray(changes.savedPrompts)) {
    const createdAt = new Map(
      stored.savedPrompts.map((prompt) => [prompt.id, prompt.createdAt]),
    );
    savedPrompts = changes.savedPrompts.map((prompt) => ({
      ...prompt,
      createdAt: createdAt.get(prompt.id) ?? prompt.createdAt,
    }));
  }

  const rows = new Map(stored.rows.map((row) => [rowKey(row), row]));
  for (const row of changes.upsertRows ?? []) {
    if (isRow(row)) rows.set(rowKey(row), row);
  }
  for (const row of changes.moveRows ?? []) {
    if (!isRow(row)) continue;
    const existing = rows.get(rowKey(row));
    rows.set(
      rowKey(row),
      existing
        ? { ...existing, sortOrder: row.sortOrder, status: row.status }
        : row,
    );
  }
  for (const row of changes.removeRows ?? []) {
    if (isRecord(row)) rows.delete(rowKey(row as PersistedWorkspaceProject));
  }

  return { config, rows: [...rows.values()], savedPrompts };
};

// A tab sends entire rows and prompt lists. Preserve fields and prompts
// that only a different tab changed since this tab last saw them.
export function mergeBrowserChanges(
  stored: StoredWorkspace,
  changes: WorkspaceChanges,
  base?: WorkspaceBaseline,
): WorkspaceChanges {
  if (!base) return changes;
  const merged = { ...changes };
  if (changes.savedPrompts) {
    const before = base.savedPrompts;
    const original = new Map(before.map((p) => [p.id, JSON.stringify(p)]));
    const next = new Map(stored.savedPrompts.map((p) => [p.id, p]));
    const ids = new Set(changes.savedPrompts.map((p) => p.id));
    for (const id of original.keys()) if (!ids.has(id)) next.delete(id);
    for (const prompt of changes.savedPrompts) {
      if (original.get(prompt.id) !== JSON.stringify(prompt))
        next.set(prompt.id, prompt);
    }
    const kept = before.filter((prompt) => ids.has(prompt.id));
    const moved = changes.savedPrompts
      .filter((prompt) => original.has(prompt.id))
      .some((prompt, index) => prompt.id !== kept[index]?.id);
    const order = moved
      ? new Set([...ids, ...next.keys()])
      : new Set(next.keys());
    merged.savedPrompts = Array.from(order).flatMap((id) => next.get(id) ?? []);
  }
  if (changes.upsertRows) {
    const priorRows = new Map(base.rows.map((row) => [rowKey(row), row]));
    const latest = new Map(stored.rows.map((r) => [rowKey(r), r]));
    merged.upsertRows = changes.upsertRows.map((row) => {
      const prior = priorRows.get(rowKey(row));
      const current = latest.get(rowKey(row));
      if (!prior || !current) return row;
      const ui = row.ui;
      let combined = ui;
      if (isRecord(ui) && isRecord(current.ui) && isRecord(prior.ui)) {
        const original = prior.ui;
        combined = {
          ...current.ui,
          ...Object.fromEntries(
            Object.entries(ui).filter(
              ([key, value]) =>
                JSON.stringify(value) !== JSON.stringify(original[key]),
            ),
          ),
        };
      }
      return {
        ...row,
        ui: combined,
        status: row.status === prior.status ? current.status : row.status,
        sortOrder:
          row.sortOrder === prior.sortOrder ? current.sortOrder : row.sortOrder,
        lastUsedAt:
          row.lastUsedAt === prior.lastUsedAt
            ? current.lastUsedAt
            : row.lastUsedAt,
      };
    });
  }
  return merged;
}

/** The raw workspace a stored one loads as (main's loadPersistedState). */
export const workspaceFromStored = (
  stored: StoredWorkspace,
): PersistedWorkspace => ({
  ...stateFromConfig(stored.config),
  savedPrompts: stored.savedPrompts,
  // Grouped as main orders them: by host, open before closed, by place.
  workspaceProjects: [...stored.rows].sort(
    (a, b) =>
      a.hostId.localeCompare(b.hostId) ||
      Number(a.status === "closed") - Number(b.status === "closed") ||
      a.sortOrder - b.sortOrder,
  ),
});

/** The desktop's workspace: the main process's database, over IPC. */
export const createDesktopWorkspaceStorage = (
  desktopApi: DesktopApi,
): WorkspaceStorage => ({
  load: () => desktopApi.loadState(),
  saveChanges: (changes) => desktopApi.saveWorkspaceChanges(changes),
  // The desktop's workspace is the app's own; nothing forgets it.
  clear: async () => undefined,
});

const STORE = "workspace";
const KEY = "current";

const request = <T>(operation: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    operation.onsuccess = () => resolve(operation.result);
    operation.onerror = () => reject(operation.error);
  });

export interface PeerBroadcastChannel {
  onmessage: ((event: MessageEvent) => void) | null;
  postMessage(message: unknown): void;
  close(): void;
}

/**
 * A browser client's workspace in IndexedDB. Writes are applied one at a
 * time in the order they were made, each in its own transaction, so a
 * load sees every save that resolved before it.
 */
export const createIndexedDbWorkspaceStorage = ({
  broadcastChannel = typeof BroadcastChannel !== "undefined"
    ? (name: string) => new BroadcastChannel(name)
    : undefined,
  databaseName = "dream-workspace",
  indexedDb = globalThis.indexedDB,
}: {
  broadcastChannel?: (name: string) => PeerBroadcastChannel;
  databaseName?: string;
  indexedDb?: IDBFactory;
} = {}): WorkspaceStorage => {
  let opening: Promise<IDBDatabase> | null = null;
  const open = () => {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      if (!indexedDb) {
        reject(new Error("This browser cannot store a workspace."));
        return;
      }
      const opened = indexedDb.open(databaseName, 1);
      opened.onupgradeneeded = () => opened.result.createObjectStore(STORE);
      opened.onsuccess = () => resolve(opened.result);
      opened.onerror = () => reject(opened.error);
    }).catch((error: unknown) => {
      opening = null;
      throw error;
    });
    return opening;
  };

  const decode = (value: unknown): StoredWorkspace => {
    if (!isRecord(value)) return emptyStoredWorkspace();
    return {
      config: isRecord(value.config) ? value.config : {},
      rows: Array.isArray(value.rows) ? value.rows.filter(isRow) : [],
      savedPrompts: Array.isArray(value.savedPrompts)
        ? (value.savedPrompts as SavedPrompt[])
        : [],
    };
  };

  const read = async () => {
    const database = await open();
    return decode(
      await request(
        database.transaction(STORE, "readonly").objectStore(STORE).get(KEY),
      ),
    );
  };

  let channel: PeerBroadcastChannel | undefined;
  const listeners = new Set<() => void>();
  // The read and put share a transaction across every tab. A successful
  // request can still be rolled back, so acknowledge only on complete.
  const write = async (
    changes?: WorkspaceChanges,
    base?: WorkspaceBaseline,
  ) => {
    const database = await open();
    await new Promise<void>((resolve, reject) => {
      const tx = database.transaction(STORE, "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () =>
        reject(tx.error ?? new Error("Workspace write aborted."));
      const store = tx.objectStore(STORE);
      if (!changes) {
        store.clear();
        return;
      }
      const prior = store.get(KEY);
      prior.onsuccess = () => {
        try {
          const stored = decode(prior.result);
          const next = applyWorkspaceChanges(
            stored,
            mergeBrowserChanges(stored, changes, base),
          );
          store.put(JSON.parse(JSON.stringify(next)), KEY);
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
    });
    // The notification carries no workspace data, credentials or drafts.
    channel?.postMessage("changed");
  };

  // One write at a time: each reads what the one before it wrote.
  let writing: Promise<unknown> = Promise.resolve();
  const serially = <T>(work: () => Promise<T>) => {
    const next = writing.then(work, work);
    writing = next.catch(() => undefined);
    return next;
  };

  return {
    load: () => serially(async () => workspaceFromStored(await read())),

    subscribe(notify) {
      if (!broadcastChannel) return () => {};
      if (!channel) {
        channel = broadcastChannel(databaseName);
        channel.onmessage = () => {
          for (const listener of listeners) listener();
        };
      }
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
        if (!listeners.size) {
          channel?.close();
          channel = undefined;
        }
      };
    },
    saveChanges: (changes, base) =>
      serially(async () => {
        await write(changes, base);
        return true;
      }),
    clear: () => serially(() => write()),
  };
};
