import type { UIMessage } from "ai";
import { expect, test } from "vitest";
import { readCollection } from "./collection-requests";

const asked = (id: string, text: string, imageRequest?: object): UIMessage => ({
  id,
  metadata: imageRequest ? { imageRequest } : {},
  parts: [{ text, type: "text" }],
  role: "user",
});

const image = (id: string, extra: object) =>
  ({
    input: {},
    state: "output-available",
    toolCallId: id,
    toolMetadata: { kind: "image" },
    toolName: "generateImage",
    type: "dynamic-tool",
    ...extra,
  }) as unknown as UIMessage["parts"][number];

const replied = (id: string, ...parts: UIMessage["parts"]): UIMessage => ({
  id,
  metadata: { provider: "openai" },
  parts,
  role: "assistant",
});

const text = (value: string) => ({ text: value, type: "text" as const });

test("groups images by the request that made them, newest first", () => {
  const { others, requests } = readCollection({
    files: ["a.png", "b.png", "mine.jpg", "notes.txt"],
    messages: [
      asked("1", "A fox", { count: 1 }),
      replied("1r", image("i1", { output: { file: "a.png" } })),
      asked("2", "What is a fox?"),
      replied("2r", text("An animal.")),
      asked("3", "Make it blue", { count: 1, references: ["a.png"] }),
      replied("3r", image("i2", { output: { file: "b.png" } })),
    ],
    running: false,
  });
  expect(requests.map(({ id, images }) => [id, images])).toEqual([
    ["3", ["b.png"]],
    ["1", ["a.png"]],
  ]);
  expect(requests[0]).toMatchObject({
    pending: 0,
    prompt: "Make it blue",
    provider: "openai",
    references: ["a.png"],
    reply: null,
  });
  expect(others).toEqual(["mine.jpg"]);
});

test("only the running request has images to come", () => {
  const messages = [
    asked("1", "A fox", { count: 2 }),
    replied("1r", image("i1", { output: { file: "a.png" } })),
    asked("2", "An owl", { count: 3 }),
    replied(
      "2r",
      image("i2", { output: { file: "b.png" } }),
      image("i3", { errorText: "Limit reached.", state: "output-error" }),
      image("i4", { state: "input-available" }),
    ),
  ];
  const pendingOf = (running: boolean) =>
    readCollection({ files: null, messages, running }).requests.map(
      ({ pending }) => pending,
    );
  expect(pendingOf(true)).toEqual([1, 0]);
  expect(pendingOf(false)).toEqual([0, 0]);
});

test("an image the folder does not list yet is shown for the latest request only", () => {
  const { requests } = readCollection({
    files: [],
    messages: [
      asked("1", "A fox", { count: 1 }),
      replied("1r", image("i1", { output: { file: "deleted.png" } })),
      asked("2", "An owl", { count: 1 }),
      replied("2r", image("i2", { output: { file: "new.png" } })),
    ],
    running: false,
  });
  expect(requests.map(({ images }) => images)).toEqual([["new.png"]]);
});

test("an image changed in place belongs to its last request", () => {
  const { requests } = readCollection({
    files: ["a.png"],
    messages: [
      asked("1", "A fox", { count: 1 }),
      replied("1r", image("i1", { output: { file: "a.png" } })),
      asked("2", "Change it"),
      replied("2r", image("i2", { output: { file: "a.png" } })),
    ],
    running: false,
  });
  expect(requests.map(({ images }) => images)).toEqual([["a.png"]]);
});

test("a finished request without an image says what the agent said", () => {
  const messages = [
    asked("1", "A fox", { count: 1 }),
    replied("1r", text("Let me try."), text("I can't create images.")),
  ];
  const read = (running: boolean) =>
    readCollection({ files: [], messages, running }).requests[0];
  expect(read(true)).toMatchObject({ pending: 1, reply: null });
  expect(read(false)).toMatchObject({
    pending: 0,
    reply: "Let me try.\nI can't create images.",
  });
});
