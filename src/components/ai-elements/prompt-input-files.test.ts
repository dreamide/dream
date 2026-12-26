import { expect, test } from "vitest";
import {
  clearAttachments,
  createAttachment,
  limitPromptFiles,
  removeAttachment,
  selectPromptFiles,
} from "./prompt-input-files";

const image = new File(["x"], "a.png", { type: "image/png" });
const large = new File(["xx"], "b.jpeg", { type: "image/jpeg" });
const text = new File(["x"], "c.txt", { type: "text/plain" });

test("prompt selection filters by type before size and retains valid files", () => {
  const files = [large, text, image];
  expect(selectPromptFiles(files, "image/*", 1)).toEqual([image]);
  expect(selectPromptFiles(files, " image/png , text/plain ")).toEqual([
    text,
    image,
  ]);
  expect(selectPromptFiles([text], "image/*", 1)).toBe("accept");
  expect(selectPromptFiles([text, large], "image/*", 1)).toBe("max_file_size");
  expect(selectPromptFiles([], "image/*", 1)).toEqual([]);
});
test("capacity respects attachments from earlier drops", () => {
  const files = [image, text];
  expect(limitPromptFiles(files, 2)).toEqual(files);
  expect(limitPromptFiles(files, 1, 2)).toEqual([image]);
  expect(limitPromptFiles(files, 3, 2)).toEqual([]);
});
test("removing one attachment releases only its own object URL", async () => {
  const a = createAttachment(image);
  const b = createAttachment(text);
  const rest = removeAttachment([a, b], a.id);
  expect(rest).toEqual([b]);
  await expect(fetch(a.url)).rejects.toThrow();
  expect(await (await fetch(b.url)).text()).toBe("x");
  expect(clearAttachments(rest)).toEqual([]);
  await expect(fetch(b.url)).rejects.toThrow();
});
