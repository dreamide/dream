// The Memory tab's reading and editing of a bot home's memory/: which files it
// lists and in what order, what each is called, and how local edit buffers stay
// put across refreshes while clean files follow disk changes.
import { expect, test } from "vitest";
import {
  MEMORY_INDEX,
  memoryBuffersReducer,
  memoryFilesOf,
  memoryTopicName,
  resolveMemoryBuffer,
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

test("clean buffers follow fresh disk updates, while stale refreshes keep saved text", () => {
  expect(resolveMemoryBuffer({}, MEMORY_INDEX, null)).toBeNull();
  expect(resolveMemoryBuffer({}, MEMORY_INDEX, "# Memory\n")).toEqual({
    diskContent: "# Memory\n",
    draftContent: "# Memory\n",
    error: null,
    status: "clean",
  });

  // After a save, a not-yet-fresh resource snapshot still holds the pre-save text.
  let buffers = memoryBuffersReducer(
    {},
    {
      content: "# Memory\nBe concise.\n",
      diskContent: "# Memory\n",
      key: MEMORY_INDEX,
      type: "edit-from-disk",
    },
  );
  buffers = memoryBuffersReducer(buffers, {
    key: MEMORY_INDEX,
    type: "save-start",
  });
  buffers = memoryBuffersReducer(buffers, {
    content: "# Memory\nBe concise.\n",
    key: MEMORY_INDEX,
    type: "save-success",
  });

  expect(
    resolveMemoryBuffer(buffers, MEMORY_INDEX, "# Memory\n", false),
  ).toEqual({
    diskContent: "# Memory\nBe concise.\n",
    draftContent: "# Memory\nBe concise.\n",
    error: null,
    status: "clean",
  });

  // Once a fresh read arrives with a Bot's newer text, a clean buffer adopts it.
  expect(
    resolveMemoryBuffer(buffers, MEMORY_INDEX, "# Memory\nFrom bot.\n", true),
  ).toEqual({
    diskContent: "# Memory\nFrom bot.\n",
    draftContent: "# Memory\nFrom bot.\n",
    error: null,
    status: "clean",
  });

  // Editing after the fresh read bases expected diskContent on the newer text.
  const next = memoryBuffersReducer(buffers, {
    content: "# Memory\nFrom bot.\nEdited.\n",
    diskContent: "# Memory\nFrom bot.\n",
    key: MEMORY_INDEX,
    type: "edit-from-disk",
  });
  expect(next[MEMORY_INDEX]).toEqual({
    diskContent: "# Memory\nFrom bot.\n",
    draftContent: "# Memory\nFrom bot.\nEdited.\n",
    error: null,
    status: "dirty",
  });
});

test("dirty and conflicted buffers are preserved when disk content refreshes", () => {
  let buffers = memoryBuffersReducer(
    {},
    {
      content: "# Memory\nMy draft\n",
      diskContent: "# Memory\n",
      key: MEMORY_INDEX,
      type: "edit-from-disk",
    },
  );

  // Even when a fresh read from disk changes, the unsaved draft stays put.
  expect(
    resolveMemoryBuffer(buffers, MEMORY_INDEX, "# Memory\nBot change\n", true),
  ).toEqual({
    diskContent: "# Memory\n",
    draftContent: "# Memory\nMy draft\n",
    error: null,
    status: "dirty",
  });

  // Continuing to edit keeps the original diskContent so save still detects a 409.
  buffers = memoryBuffersReducer(buffers, {
    content: "# Memory\nMy draft 2\n",
    diskContent: "# Memory\n",
    key: MEMORY_INDEX,
    type: "edit-from-disk",
  });
  expect(buffers[MEMORY_INDEX]?.diskContent).toBe("# Memory\n");

  const conflict = new Error("conflict");
  buffers = memoryBuffersReducer(buffers, {
    key: MEMORY_INDEX,
    type: "save-start",
  });
  buffers = memoryBuffersReducer(buffers, {
    error: conflict,
    key: MEMORY_INDEX,
    type: "save-conflict",
  });
  expect(
    resolveMemoryBuffer(buffers, MEMORY_INDEX, "# Memory\nBot change\n", true),
  ).toEqual({
    diskContent: "# Memory\n",
    draftContent: "# Memory\nMy draft 2\n",
    error: conflict,
    status: "conflict",
  });

  // Invalidating on reload drops the conflict and adopts the fresh disk text.
  buffers = memoryBuffersReducer(buffers, {
    key: MEMORY_INDEX,
    type: "invalidate",
  });
  expect(
    resolveMemoryBuffer(buffers, MEMORY_INDEX, "# Memory\nBot change\n", true),
  ).toEqual({
    diskContent: "# Memory\nBot change\n",
    draftContent: "# Memory\nBot change\n",
    error: null,
    status: "clean",
  });
});
