import { randomUUID } from "node:crypto";
import {
  DEFAULT_HTML_HEIGHT,
  htmlRenderHeight,
  htmlRenderTitle,
} from "@dream/protocol/html-render.js";
import { z } from "zod";
import { defineTool } from "../shared/mcp-handler.js";

const MAX_BYTES = 1024 * 1024;
const inputSchema = z.strictObject({
  title: htmlRenderTitle,
  height: htmlRenderHeight.default(DEFAULT_HTML_HEIGHT),
  html: z
    .string()
    .max(MAX_BYTES)
    .regex(/^\s*<(?:!doctype\s+html\b|!--|[a-z][\w:-]*[\s/>])/i)
    .refine((html) => Buffer.byteLength(html, "utf8") <= MAX_BYTES),
});

// Never put the raw call (even a malformed one) in the turn stream.
export function htmlRenderSummary(args) {
  return {
    title: htmlRenderTitle.safeParse(args?.title).data ?? "",
    height:
      htmlRenderHeight.safeParse(args?.height).data ?? DEFAULT_HTML_HEIGHT,
  };
}

/** The Host supplies the owner. No provider session, file or URL resolution. */
async function publishHtml(
  { catalog, chatId, signal },
  { html, title, height },
) {
  signal?.throwIfAborted();
  if (!catalog || !chatId) throw new Error("A saved chat is required.");
  const attachmentId = randomUUID();
  await catalog.saveHtmlDocument({ chatId, attachmentId, html });
  signal?.throwIfAborted();
  return { htmlRender: { version: 1, attachmentId, title, height } };
}

export function createHtmlPublisher({ catalog, chatId, signal }) {
  let used = false;
  const tool = defineTool(
    "Publish a requested visual inline as self-contained HTML (up to 1 MiB) with inline CSS and JavaScript. No external resources. Use data-theme on the root for light/dark mode. Keep surrounding prose brief. For source requests use a normal code block instead.",
    inputSchema,
    (input) => {
      used = true;
      return publishHtml({ catalog, chatId, signal }, input);
    },
    {
      errorMessage:
        "Could not publish visual. Use a title (1–120 characters), inline HTML (up to 1 MiB) and optional height (100–900).",
    },
  );
  return {
    tool,
    // A stopped or failed turn may never have saved the returned reference.
    // The save queue places this after any in-flight insert for this chat.
    async settle() {
      if (!used || !catalog || !chatId) return;
      await catalog.discardPendingHtml(chatId).catch(() => {
        // Startup also reclaims documents whose turn never saved them.
        console.warn("Unable to reclaim unpublished HTML documents.");
      });
    },
  };
}
