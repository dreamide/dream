// The Memory tab's reading of a bot home's memory/: which files it lists
// and in what order, what each is called, and which links in a memory file
// open another memory file in the tab rather than leaving it.
import { expect, test } from "vitest";
import {
  identityFilesOf,
  MEMORY_INDEX,
  memoryFilesOf,
  memoryLinkTarget,
  memoryTopicName,
  SOUL_FILE,
} from "./bot-memory-panel";

test("identity lists SOUL.md first, then MEMORY.md and topics by path", () => {
  expect(
    identityFilesOf([
      "memory/projects/dream.md",
      "memory/MEMORY.md",
      "memory/people.md",
      "workspace/notes.md",
    ]),
  ).toEqual([
    SOUL_FILE,
    MEMORY_INDEX,
    "memory/people.md",
    "memory/projects/dream.md",
  ]);
  expect(identityFilesOf([])).toEqual([SOUL_FILE, MEMORY_INDEX]);
});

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

test("a relative link resolves from the file it is in, and only into memory/", () => {
  expect(memoryLinkTarget(MEMORY_INDEX, "preferences.md")).toBe(
    "memory/preferences.md",
  );
  expect(memoryLinkTarget(MEMORY_INDEX, "./projects/dream.md#goals")).toBe(
    "memory/projects/dream.md",
  );
  expect(memoryLinkTarget("memory/projects/dream.md", "../people.md")).toBe(
    "memory/people.md",
  );
  expect(memoryLinkTarget(MEMORY_INDEX, "my%20notes.md")).toBe(
    "memory/my notes.md",
  );
  expect(memoryLinkTarget(MEMORY_INDEX, "../AGENTS.md")).toBeNull();
  expect(memoryLinkTarget(MEMORY_INDEX, "../../etc/passwd")).toBeNull();
  expect(memoryLinkTarget(MEMORY_INDEX, "https://example.com")).toBeNull();
  expect(memoryLinkTarget(MEMORY_INDEX, "mailto:me@example.com")).toBeNull();
  expect(memoryLinkTarget(MEMORY_INDEX, "#section")).toBeNull();
  expect(memoryLinkTarget(MEMORY_INDEX, "100%.md")).toBeNull();
});
