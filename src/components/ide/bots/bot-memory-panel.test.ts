// The Memory tab's file listing/naming rules and its dedicated
// FileEditorSession backing: drafts survive closing or switching the Memory
// panel, clean files revalidate in the background on refresh without dropping
// the editor buffer, and 409 save conflicts preserve drafts until reloaded.
import { expect, test, vi } from "vitest";
import { ApiError } from "@/lib/api-client";
import { createFileEditorSessions } from "../file-editor-session";
import {
  MEMORY_INDEX,
  memoryFilesOf,
  memoryTopicName,
} from "./bot-memory-panel";

test("the index comes first, even before it exists, then the topics by path", () => {
  expect(
    memoryFilesOf([
      "memory/projects/dream.md",
      "memory/MEMORY.md",
      "memory/people.md",
      "workspace/notes.md",
    ]),
  ).toEqual([MEMORY_INDEX, "memory/people.md", "memory/projects/dream.md"]);
  expect(memoryFilesOf([])).toEqual([MEMORY_INDEX]);
});

test("a topic is named by its path under memory/, without .md", () => {
  expect(memoryTopicName("memory/preferences.md")).toBe("preferences");
  expect(memoryTopicName("memory/projects/dream.md")).toBe("projects/dream");
  expect(memoryTopicName("memory/notes.txt")).toBe("notes.txt");
});

test("FileEditorSession preserves memory drafts across panel remounts, keeps clean buffers mounted on refresh/save, and handles conflicts cleanly", async () => {
  let disk = "# Memory\n";
  const readProjectFile = vi.fn(async () => ({
    content: disk,
    lineEnding: "lf" as const,
    readOnlyReason: null,
    writable: true,
  }));
  const writeProjectFile = vi.fn(async ({ content, expectedContent }) => {
    if (expectedContent !== disk) {
      throw new ApiError("/api/project-files/write", 409, "Changed on disk");
    }
    disk = content;
    return { content: disk };
  });

  const sessions = createFileEditorSessions({
    api: { readProjectFile, writeProjectFile } as never,
    getProjectScope: () => ({ hostId: "local", projectPath: "/bots/ann" }),
  });

  const session = sessions.session("bot-proj");
  session.open(MEMORY_INDEX);
  await vi.waitFor(() =>
    expect(session.getSnapshot().buffers[MEMORY_INDEX]?.status).toBe("clean"),
  );

  // Saving updates diskContent cleanly without dropping the active buffer.
  session.edit(MEMORY_INDEX, "# Memory\nSaved note\n");
  expect(await session.save(MEMORY_INDEX)).toBe(true);
  expect(session.getSnapshot().buffers[MEMORY_INDEX]).toMatchObject({
    diskContent: "# Memory\nSaved note\n",
    draftContent: "# Memory\nSaved note\n",
    status: "clean",
  });

  // A background refresh revalidates a clean memory file without dropping it.
  disk = "# Memory\nBot update\n";
  sessions.refresh("bot-proj");
  expect(session.getSnapshot().buffers[MEMORY_INDEX]?.draftContent).toBe(
    "# Memory\nSaved note\n",
  );
  await vi.waitFor(() =>
    expect(session.getSnapshot().buffers[MEMORY_INDEX]?.draftContent).toBe(
      "# Memory\nBot update\n",
    ),
  );

  // Unsaved draft stays put across refresh and re-opening (e.g. panel remount).
  session.edit(MEMORY_INDEX, "# Memory\nMy draft\n");
  disk = "# Memory\nNewer bot update\n";
  sessions.refresh("bot-proj");
  session.open(MEMORY_INDEX);
  expect(session.getSnapshot().buffers[MEMORY_INDEX]).toMatchObject({
    diskContent: "# Memory\nBot update\n",
    draftContent: "# Memory\nMy draft\n",
    status: "dirty",
  });

  // Saving against a newer disk file surfaces a 409 conflict without losing draft.
  expect(await session.save(MEMORY_INDEX)).toBe(false);
  expect(session.getSnapshot().buffers[MEMORY_INDEX]).toMatchObject({
    draftContent: "# Memory\nMy draft\n",
    status: "conflict",
  });

  // Reloading drops the conflict and adopts the Bot's fresh disk content.
  session.reload(MEMORY_INDEX);
  await vi.waitFor(() =>
    expect(session.getSnapshot().buffers[MEMORY_INDEX]).toMatchObject({
      diskContent: "# Memory\nNewer bot update\n",
      draftContent: "# Memory\nNewer bot update\n",
      status: "clean",
    }),
  );
});
