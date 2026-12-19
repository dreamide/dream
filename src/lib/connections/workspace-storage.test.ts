import { describe, expect, test } from "vitest";
import type { PersistedWorkspaceProject, SavedPrompt } from "@/types/ide";
import {
  applyWorkspaceChanges,
  emptyStoredWorkspace,
  mergeBrowserChanges,
  type StoredWorkspace,
  workspaceFromStored,
} from "./workspace-storage";

const makePrompt = (
  id: string,
  name: string,
  createdAt = "2026-01-01T00:00:00.000Z",
): SavedPrompt => ({
  createdAt,
  id,
  name,
  prompt: `prompt-${name}`,
  updatedAt: createdAt,
});

const makeRow = (
  projectId: string,
  overrides: Partial<PersistedWorkspaceProject> = {},
): PersistedWorkspaceProject => ({
  hostId: "local",
  lastUsedAt: "2026-01-01T00:00:00.000Z",
  projectId,
  snapshot: {},
  sortOrder: 0,
  status: "open",
  ui: {
    changesDiffWordWrap: true,
    rightPanelOpen: false,
    rightPanelView: "git",
  },
  ...overrides,
});

describe("workspace-storage", () => {
  test("applyWorkspaceChanges preserves prompt createdAt and handles upsert, move, remove", () => {
    const initial: StoredWorkspace = {
      config: { chatSort: "recent" },
      rows: [makeRow("p1", { sortOrder: 0 }), makeRow("p2", { sortOrder: 1 })],
      savedPrompts: [makePrompt("sp1", "First", "2025-01-01T00:00:00.000Z")],
    };

    const next = applyWorkspaceChanges(initial, {
      config: { chatSort: "titleAsc" },
      moveRows: [makeRow("p2", { sortOrder: 5, status: "closed" })],
      removeRows: [{ hostId: "local", projectId: "p1" }],
      savedPrompts: [
        makePrompt("sp1", "Renamed", "2026-05-01T00:00:00.000Z"),
        makePrompt("sp2", "Second", "2026-05-02T00:00:00.000Z"),
      ],
      upsertRows: [makeRow("p3", { sortOrder: 2 })],
    });

    expect(next.config).toEqual({ chatSort: "titleAsc" });
    expect(next.savedPrompts).toEqual([
      {
        ...makePrompt("sp1", "Renamed", "2026-05-01T00:00:00.000Z"),
        createdAt: "2025-01-01T00:00:00.000Z",
      },
      makePrompt("sp2", "Second", "2026-05-02T00:00:00.000Z"),
    ]);
    const workspace = workspaceFromStored(next);
    expect(
      workspace.workspaceProjects.map((r) => [r.projectId, r.status]),
    ).toEqual([
      ["p3", "open"],
      ["p2", "closed"],
    ]);
  });

  test("mergeBrowserChanges preserves sibling tab edits to savedPrompts and row UI", () => {
    const basePrompt = makePrompt("sp1", "Original");
    const peerAdded = makePrompt("sp-peer", "Peer Prompt");
    const localAdded = makePrompt("sp-local", "Local Prompt");

    const baseRow = makeRow("p1", {
      sortOrder: 0,
      status: "open",
      ui: {
        changesDiffWordWrap: true,
        rightPanelOpen: false,
        rightPanelView: "git",
      },
    });
    const peerRow = makeRow("p1", {
      sortOrder: 3,
      status: "open",
      ui: {
        changesDiffWordWrap: true,
        rightPanelOpen: true,
        rightPanelView: "files",
      },
    });
    const localRow = makeRow("p1", {
      sortOrder: 0,
      status: "open",
      ui: {
        changesDiffWordWrap: false,
        rightPanelOpen: false,
        rightPanelView: "git",
      },
    });

    const stored: StoredWorkspace = {
      ...emptyStoredWorkspace(),
      rows: [peerRow],
      savedPrompts: [basePrompt, peerAdded],
    };

    const merged = mergeBrowserChanges(
      stored,
      {
        savedPrompts: [basePrompt, localAdded],
        upsertRows: [localRow],
      },
      {
        rows: [baseRow],
        savedPrompts: [basePrompt],
      },
    );

    expect(merged.savedPrompts?.map((p) => p.id)).toEqual([
      "sp1",
      "sp-peer",
      "sp-local",
    ]);
    expect(merged.upsertRows?.[0]).toMatchObject({
      projectId: "p1",
      sortOrder: 3,
      status: "open",
      ui: {
        changesDiffWordWrap: false,
        rightPanelOpen: true,
        rightPanelView: "files",
      },
    });
  });

  test("mergeBrowserChanges respects explicit prompt deletion while keeping peer additions", () => {
    const p1 = makePrompt("sp1", "Keep");
    const p2 = makePrompt("sp2", "Delete Me");
    const p3 = makePrompt("sp3", "Peer New");
    const stored: StoredWorkspace = {
      ...emptyStoredWorkspace(),
      savedPrompts: [p1, p2, p3],
    };

    const merged = mergeBrowserChanges(
      stored,
      { savedPrompts: [p1] },
      { rows: [], savedPrompts: [p1, p2] },
    );
    expect(merged.savedPrompts?.map((p) => p.id)).toEqual(["sp1", "sp3"]);
  });
});
