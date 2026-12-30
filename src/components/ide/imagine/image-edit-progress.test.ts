import type { UIMessage } from "ai";
import { expect, test } from "vitest";
import { readImageEditProgress } from "./image-edit-progress";

const asked = (metadata?: unknown): UIMessage => ({
  id: "ask",
  metadata,
  parts: [{ text: "@fox.png red", type: "text" }],
  role: "user",
});
const imageEdit = { file: "fox.png", prompt: "red" };

test("only the last message's edit is in progress", () => {
  expect(readImageEditProgress([])).toBeNull();
  expect(readImageEditProgress([asked({ imageEdit }), asked()])).toBeNull();
  expect(readImageEditProgress([asked(), asked({ imageEdit })])).toEqual({
    error: null,
    file: "fox.png",
    id: "ask",
    made: [],
    reply: null,
  });
});

test("reads what the agent made, said and failed at", () => {
  const reply = {
    id: "reply",
    parts: [
      {
        errorText: "Out of quota",
        input: {},
        state: "output-error",
        toolCallId: "1",
        type: "tool-generateImage",
      },
      {
        input: {},
        output: { file: "fox-2.png" },
        state: "output-available",
        toolCallId: "2",
        type: "tool-generateImage",
      },
      { text: " Done. ", type: "text" },
    ],
    role: "assistant",
  } as UIMessage;
  expect(readImageEditProgress([asked({ imageEdit }), reply])).toMatchObject({
    error: "Out of quota",
    made: ["fox-2.png"],
    reply: "Done.",
  });
});
