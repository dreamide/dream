/**
 * Saving the client's workspace a change at a time: what the main process
 * last stored (config rows, saved prompts, a row per project) against what
 * the encoded state says now, and the difference as `WorkspaceChanges`.
 *
 * Which rows a state has, and in what order, is the codec's rule
 * (`workspaceRowsOf`). This module decides what to send for them: a row of
 * a host this window describes (has loaded) is written whole and removed
 * when its project goes; a row of a host it does not describe only moves,
 * and is never removed from here. It is the only workspace save policy;
 * the main process applies the result (persisted-state.js).
 *
 * Pure: the store's save scheduler calls it (store/save-scheduler.ts).
 */

import {
  stateToConfig,
  workspaceRowsOf,
} from "@dream/desktop-shared/persisted-state-codec.js";
import type { WorkspaceBaseline } from "@/lib/connections/workspace-storage";
import type {
  PersistedIdeState,
  PersistedWorkspace,
  PersistedWorkspaceProject,
  SavedPrompt,
  WorkspaceChanges,
} from "@/types/ide";

/** What one save (or the load) holds, comparable value by value. */
export interface WorkspaceRecord {
  /** Config key -> JSON of its value. */
  config: Map<string, string>;
  /** JSON of the saved prompts; null when unknown. */
  savedPrompts: string | null;
  /** Structured saved prompts for storage-neutral baselines. */
  savedPromptItems: SavedPrompt[];
  /** `hostId\0projectId` -> the row and its JSON. */
  rows: Map<string, { json: string; row: PersistedWorkspaceProject }>;
}

const rowKey = (row: { hostId: string; projectId: string }) =>
  `${row.hostId}\0${row.projectId}`;

const rowJson = (row: PersistedWorkspaceProject) =>
  JSON.stringify([
    row.status,
    row.sortOrder,
    row.ui,
    row.lastUsedAt,
    row.snapshot,
  ]);

const recordRows = (rows: PersistedWorkspaceProject[]) =>
  new Map(rows.map((row) => [rowKey(row), { json: rowJson(row), row }]));

const recordConfig = (config: Record<string, unknown>) =>
  new Map(
    Object.entries(config).map(([key, value]) => [
      key,
      JSON.stringify(value ?? null),
    ]),
  );

/** What the main process loaded: the baseline the first save is against. */
export const recordLoadedWorkspace = (
  loaded: PersistedWorkspace,
): WorkspaceRecord => {
  const prompts = Array.isArray(loaded.savedPrompts)
    ? (loaded.savedPrompts as SavedPrompt[])
    : null;
  return {
    config: recordConfig(
      // The loaded top-level fields and settings, raw: what config holds.
      stateToConfig(loaded as unknown as PersistedIdeState),
    ),
    savedPrompts: prompts ? JSON.stringify(prompts) : null,
    savedPromptItems: prompts ?? [],
    rows: recordRows(loaded.workspaceProjects ?? []),
  };
};

/**
 * What `encoded` says, for the parts asked for: `rows` needs the whole
 * encoded state (a project's UI is checked against its chats), config and
 * saved prompts do not.
 */
export const recordWorkspace = (
  encoded: PersistedIdeState,
  { rows }: { rows: boolean },
): Partial<WorkspaceRecord> &
  Pick<WorkspaceRecord, "config" | "savedPrompts" | "savedPromptItems"> => ({
  config: recordConfig(stateToConfig(encoded)),
  savedPrompts: JSON.stringify(encoded.savedPrompts),
  savedPromptItems: encoded.savedPrompts,
  ...(rows
    ? {
        rows: recordRows(
          workspaceRowsOf(encoded) as PersistedWorkspaceProject[],
        ),
      }
    : {}),
});

/**
 * The changes from `previous` to `next`, or null when there are none.
 * `previous` is updated to `next` for what is sent (callers copy `previous`
 * with `copyWorkspaceRecord` before calling so failed writes keep the prior
 * baseline intact). Absent parts of `next` are not compared.
 */
export const takeWorkspaceChanges = (
  previous: WorkspaceRecord,
  next: Partial<WorkspaceRecord>,
  describedHostIds: ReadonlySet<string>,
): WorkspaceChanges | null => {
  const changes: WorkspaceChanges = {};

  if (next.config) {
    const config: Record<string, unknown> = {};
    for (const [key, json] of next.config) {
      if (previous.config.get(key) === json) continue;
      config[key] = JSON.parse(json);
      previous.config.set(key, json);
    }
    if (Object.keys(config).length > 0) changes.config = config;
  }

  if (
    next.savedPrompts !== undefined &&
    next.savedPrompts !== null &&
    next.savedPrompts !== previous.savedPrompts
  ) {
    const parsed = JSON.parse(next.savedPrompts) as SavedPrompt[];
    changes.savedPrompts = parsed;
    previous.savedPrompts = next.savedPrompts;
    previous.savedPromptItems = parsed;
  }

  if (next.rows) {
    const upsertRows: PersistedWorkspaceProject[] = [];
    const moveRows: PersistedWorkspaceProject[] = [];
    for (const [key, entry] of next.rows) {
      const before = previous.rows.get(key);
      if (describedHostIds.has(entry.row.hostId)) {
        if (before?.json === entry.json) continue;
        upsertRows.push(entry.row);
      } else {
        // Only its status and place are this window's to save.
        if (
          before &&
          before.row.status === entry.row.status &&
          before.row.sortOrder === entry.row.sortOrder
        ) {
          continue;
        }
        moveRows.push(entry.row);
      }
      previous.rows.set(key, entry);
    }
    const removeRows: { hostId: string; projectId: string }[] = [];
    for (const [key, entry] of previous.rows) {
      if (next.rows.has(key) || !describedHostIds.has(entry.row.hostId)) {
        continue;
      }
      removeRows.push({
        hostId: entry.row.hostId,
        projectId: entry.row.projectId,
      });
      previous.rows.delete(key);
    }
    if (upsertRows.length > 0) changes.upsertRows = upsertRows;
    if (moveRows.length > 0) changes.moveRows = moveRows;
    if (removeRows.length > 0) changes.removeRows = removeRows;
  }

  return Object.keys(changes).length > 0 ? changes : null;
};

/** A shallow copy so a write only advances the baseline once committed. */
export const copyWorkspaceRecord = (
  record: WorkspaceRecord,
): WorkspaceRecord => ({
  config: new Map(record.config),
  savedPrompts: record.savedPrompts,
  savedPromptItems: record.savedPromptItems,
  rows: new Map(record.rows),
});

/** Storage-neutral view of `record` for crossing the `WorkspaceStorage` seam. */
export const workspaceBaselineOf = (
  record: WorkspaceRecord,
): WorkspaceBaseline => ({
  rows: Array.from(record.rows.values(), (entry) => entry.row),
  savedPrompts: record.savedPromptItems,
});
