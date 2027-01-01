import type { UIMessage } from "ai";
import { describe, expect, it } from "vitest";
import { chatImageFiles } from "./chat-image-files";

const call = (output: unknown, state = "output-available") => ({
  input: { prompt: "A fox" },
  output,
  state,
  toolCallId: "call",
  type: "tool-generateImage",
});

const reply = (...parts: unknown[]) =>
  ({ id: "reply", parts, role: "assistant" }) as UIMessage;

describe("chatImageFiles", () => {
  it("lists each image in the Project once, oldest first", () => {
    expect(
      chatImageFiles(
        [
          reply({ text: "Here", type: "text" }, call({ file: "b.png" })),
          reply(call({ file: "a.png" }), call({ file: "b.png" })),
        ],
        "/project",
      ),
    ).toEqual(["b.png", "a.png"]);
  });

  it("leaves out images that failed or are still being made", () => {
    expect(
      chatImageFiles(
        [
          reply(
            call({ file: "a.png" }, "output-error"),
            call(undefined, "input-available"),
          ),
        ],
        "/project",
      ),
    ).toEqual([]);
  });
});
