// @ts-check
import { z } from "zod";
import { isRecord } from "./tool-call.js";

export const HTML_RENDER_TOOL = "html_render";
export const DEFAULT_HTML_HEIGHT = 320;
export const MIN_HTML_HEIGHT = 100;
export const MAX_HTML_HEIGHT = 900;
export const htmlRenderTitle = z.string().trim().min(1).max(120);
export const htmlRenderHeight = z
  .number()
  .int()
  .min(MIN_HTML_HEIGHT)
  .max(MAX_HTML_HEIGHT);

const result = z.strictObject({
  htmlRender: z.strictObject({
    version: z.literal(1),
    attachmentId: z.uuidv4(),
    title: htmlRenderTitle,
    height: htmlRenderHeight,
  }),
});

/** @param {unknown} part */
export function isHtmlRenderPart(part) {
  return (
    isRecord(part) &&
    part.type === "dynamic-tool" &&
    part.toolName === HTML_RENDER_TOOL &&
    part.providerExecuted === true &&
    isRecord(part.toolMetadata) &&
    part.toolMetadata.kind === "htmlRender"
  );
}

/** Read only the built-in call's single JSON text result, live or saved.
 * @param {unknown} part
 */
export function decodeHtmlRender(part) {
  if (
    !isRecord(part) ||
    !isHtmlRenderPart(part) ||
    part.state !== "output-available" ||
    !isRecord(part.output) ||
    part.output.isError
  )
    return null;
  const content = part.output.content;
  if (
    !Array.isArray(content) ||
    content.length !== 1 ||
    content[0]?.type !== "text" ||
    typeof content[0].text !== "string"
  )
    return null;
  try {
    return (
      result.safeParse(JSON.parse(content[0].text)).data?.htmlRender ?? null
    );
  } catch {
    return null;
  }
}
