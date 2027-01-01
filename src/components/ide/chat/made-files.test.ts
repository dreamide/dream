import type { UIMessage } from "ai";
import { expect, test } from "vitest";
import { madeFiles, mayHaveUnreportedFiles } from "./made-files";

const PROJECT = "E:/bots/editor";

const reply = (...parts: Record<string, unknown>[]) =>
  ({
    id: "reply",
    parts: parts.map((part, index) => ({
      state: "output-available",
      toolCallId: String(index),
      ...part,
    })),
    role: "assistant",
  }) as unknown as UIMessage;

const write = (path: string, extra = {}) => ({
  input: { content: "x", file_path: path },
  output: "ok",
  type: "tool-Write",
  ...extra,
});

const change = (filePath: string, extra = {}) => ({
  additions: 1,
  binary: false,
  deletions: 0,
  filePath,
  modifiedSince: false,
  previousPath: null,
  status: "added" as const,
  ...extra,
});

test("a reply's writes are its files, once each and by their path in the folder", () => {
  const message = reply(
    write("e:\\bots\\editor\\notes\\draft.md"),
    write("E:/bots/editor/notes/draft.md"),
    write("report.md"),
    write("E:/elsewhere/outside.md"),
    write("E:/bots/editor/.cache/state.json"),
  );
  expect(madeFiles(message, PROJECT, null)).toEqual([
    "notes/draft.md",
    "report.md",
  ]);
  expect(mayHaveUnreportedFiles(message)).toBe(false);
});

test("a write that was refused, failed or is under way made nothing", () => {
  const states = ["output-denied", "output-error", "input-available"];
  const message = reply(
    ...states.map((state, index) => write(`${index}.md`, { state })),
  );
  expect(madeFiles(message, PROJECT, null)).toEqual([]);
});

test("one call can change several files, and a deletion is not one made", () => {
  const message = reply({
    input: {
      changes: [
        { kind: { type: "add" }, path: `${PROJECT}/a.md` },
        { kind: { type: "delete" }, path: `${PROJECT}/b.md` },
        { kind: "update", path: `${PROJECT}/c.md` },
      ],
    },
    output: {},
    type: "tool-fileChange",
  });
  expect(madeFiles(message, PROJECT, null)).toEqual(["a.md", "c.md"]);
});

test("a command's files come from the checkpoint, which also knows what is gone", () => {
  const message = reply(write("make.py"), {
    input: { command: "python make.py && rm make.py" },
    output: "",
    type: "tool-Bash",
  });
  expect(mayHaveUnreportedFiles(message)).toBe(true);
  expect(
    madeFiles(message, PROJECT, [
      change("report.docx", { binary: true }),
      change("make.py", { status: "deleted" }),
      change("final.md", { previousPath: "old.md", status: "renamed" }),
    ]),
  ).toEqual(["report.docx", "final.md"]);
});

test("an image the reply already shows gets no card", () => {
  const message = reply({
    input: { prompt: "a fox" },
    output: { file: "fox.png" },
    type: "tool-generateImage",
  });
  expect(madeFiles(message, PROJECT, [change("fox.png")])).toEqual([]);
});
