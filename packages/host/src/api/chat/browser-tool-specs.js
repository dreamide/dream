import { z } from "zod";
import { DEFAULT_SNAPSHOT_MAX_CHARS } from "./browser-page-scripts.js";
export const WAIT_FOR_DEFAULT_TIMEOUT_MS = 10_000;
export const WAIT_FOR_MAX_TIMEOUT_MS = 60_000;
const tabIdField = z
  .string()
  .optional()
  .describe(
    "Target tab id from browser_list_tabs. Defaults to the tab the agent used last, or the active browser tab if it has used none.",
  );

const locatorFields = {
  ref: z
    .string()
    .optional()
    .describe('Element ref from browser_snapshot, e.g. "e12". Preferred.'),
  selector: z
    .string()
    .optional()
    .describe("CSS selector, used when no ref is given."),
};

export const browserToolSpecs = {
  browser_list_tabs: {
    annotations: { readOnlyHint: true },
    description:
      "List the tabs open in Dream's built-in browser panel for this project, with ids, URLs, titles, which one the user sees (active), which ones agents have used (agent), and the agent's most recent tab (agentTabId).",
    inputSchema: z.object({}),
  },

  browser_open_tab: {
    description:
      "Open a new tab in Dream's built-in browser panel and load a URL. The tab opens in the background: the user's view does not change, and every browser tool works in it. Returns the tab id; pass it to other browser tools. Use this to preview a local dev server (e.g. http://localhost:3000) or any website.",
    inputSchema: z.object({
      url: z
        .string()
        .min(1)
        .describe("URL to load, e.g. http://localhost:3000/"),
    }),
  },

  browser_navigate: {
    description:
      "Navigate a browser tab to a URL and wait for the page to finish loading. Defaults to the tab the agent used last, or the active tab.",
    inputSchema: z.object({
      tabId: tabIdField,
      url: z.string().min(1).describe("URL to load."),
    }),
  },

  browser_go_back: {
    description:
      "Go back one entry in a browser tab's history and wait for the load.",
    inputSchema: z.object({ tabId: tabIdField }),
  },

  browser_go_forward: {
    description:
      "Go forward one entry in a browser tab's history and wait for the load.",
    inputSchema: z.object({ tabId: tabIdField }),
  },

  browser_reload: {
    description:
      "Reload a browser tab and wait for the load. Set ignoreCache to bypass the HTTP cache.",
    inputSchema: z.object({
      ignoreCache: z.boolean().optional(),
      tabId: tabIdField,
    }),
  },

  browser_activate_tab: {
    description:
      "Show a tab to the user: open the browser panel and bring the tab to the front. Other browser tools work in background tabs, so use this only when the user should see the page.",
    inputSchema: z.object({ tabId: z.string().min(1) }),
  },

  browser_close_tab: {
    description:
      "Close a browser tab. Closing the last tab leaves an empty tab in the panel.",
    inputSchema: z.object({ tabId: z.string().min(1) }),
  },

  browser_snapshot: {
    annotations: { readOnlyHint: true },
    description:
      'Get a compact text outline of the visible page: one line per element as "[ref] role \\"name\\" attrs". Use the refs with browser_click, browser_type, browser_select_option and browser_scroll. Much cheaper than a screenshot; prefer it for reading and interacting. Refs reset whenever the page navigates.',
    inputSchema: z.object({
      maxChars: z
        .number()
        .int()
        .min(500)
        .max(100_000)
        .optional()
        .describe(
          `Maximum characters to return (default ${DEFAULT_SNAPSHOT_MAX_CHARS}).`,
        ),
      selector: z
        .string()
        .optional()
        .describe(
          "Limit the outline to the subtree matching this CSS selector.",
        ),
      tabId: tabIdField,
    }),
  },

  browser_screenshot: {
    annotations: { readOnlyHint: true },
    description:
      "Capture a screenshot of the visible area of a browser tab as an image. Use for visual checks (layout, styling); use browser_snapshot for reading content.",
    inputSchema: z.object({ tabId: tabIdField }),
  },

  browser_click: {
    description:
      "Click an element identified by a snapshot ref or CSS selector. Dispatches real mouse events at the element's centre (falls back to element.click() if it is covered). Set doubleClick or button=right as needed.",
    inputSchema: z.object({
      ...locatorFields,
      button: z.enum(["left", "right", "middle"]).optional(),
      doubleClick: z.boolean().optional(),
      tabId: tabIdField,
    }),
  },

  browser_type: {
    description:
      "Type text into an input, textarea or contenteditable element using real keyboard events. Set clear=true to replace the existing value, submit=true to press Enter afterwards.",
    inputSchema: z.object({
      ...locatorFields,
      clear: z
        .boolean()
        .optional()
        .describe("Replace the current value instead of appending."),
      submit: z.boolean().optional().describe("Press Enter after typing."),
      tabId: tabIdField,
      text: z.string().describe("Text to type. Newlines are sent as Enter."),
    }),
  },

  browser_press_key: {
    description:
      'Press a key or key combination in the page, e.g. "Enter", "Escape", "Tab", "ArrowDown", "Control+A", "Shift+Tab". Sent to whatever element currently has focus.',
    inputSchema: z.object({
      key: z.string().min(1),
      tabId: tabIdField,
    }),
  },

  browser_select_option: {
    description:
      "Choose option(s) in a <select> element by value or visible label.",
    inputSchema: z.object({
      ...locatorFields,
      tabId: tabIdField,
      values: z
        .array(z.string())
        .min(1)
        .describe("Option values or labels to select."),
    }),
  },

  browser_scroll: {
    description:
      "Scroll the page (or a scrollable element) by a pixel delta, and/or scroll an element into view. Positive deltaY scrolls down.",
    inputSchema: z.object({
      ...locatorFields,
      deltaX: z.number().optional(),
      deltaY: z
        .number()
        .optional()
        .describe("Pixels to scroll vertically (default 0)."),
      tabId: tabIdField,
    }),
  },

  browser_wait_for: {
    annotations: { readOnlyHint: true },
    description:
      "Wait until a CSS selector exists, the page text contains a string, and/or the URL contains a substring. Use after actions that trigger async UI updates.",
    inputSchema: z.object({
      selector: z.string().optional(),
      tabId: tabIdField,
      text: z.string().optional(),
      timeoutMs: z
        .number()
        .int()
        .optional()
        .describe(
          `Default ${WAIT_FOR_DEFAULT_TIMEOUT_MS}, max ${WAIT_FOR_MAX_TIMEOUT_MS}.`,
        ),
      urlIncludes: z.string().optional(),
    }),
  },

  browser_evaluate: {
    description:
      "Run a JavaScript expression in the page and return its JSON-serialised result. Promises are awaited. Use for reading state (e.g. document.title, localStorage, fetch results) or small DOM manipulations.",
    inputSchema: z.object({
      expression: z.string().min(1).describe("JavaScript expression or IIFE."),
      tabId: tabIdField,
    }),
  },

  browser_console_logs: {
    annotations: { readOnlyHint: true },
    description:
      "Return console output (log/warn/error, including uncaught exceptions) captured from a browser tab since its last navigation. Set clear=true to reset the buffer after reading.",
    inputSchema: z.object({
      clear: z.boolean().optional(),
      level: z
        .enum(["debug", "info", "warning", "error"])
        .optional()
        .describe("Minimum level to include."),
      tabId: tabIdField,
    }),
  },

  browser_hover: {
    description:
      "Move the mouse over an element (snapshot ref or CSS selector) to trigger hover styles, tooltips and menus. Follow with browser_snapshot or browser_screenshot to see the result.",
    inputSchema: z.object({
      ...locatorFields,
      tabId: tabIdField,
    }),
  },

  browser_upload_file: {
    description:
      'Attach file(s) to an <input type="file"> element (snapshot ref or CSS selector). Paths must be absolute and inside the project directory.',
    inputSchema: z.object({
      ...locatorFields,
      paths: z
        .array(z.string().min(1))
        .min(1)
        .describe("File paths, absolute or relative to the project root."),
      tabId: tabIdField,
    }),
  },

  browser_network_requests: {
    annotations: { readOnlyHint: true },
    description:
      "List network requests made by a browser tab since its last navigation (method, URL, status, type, timing, failures). Filter with urlIncludes or failedOnly; set clear=true to reset the buffer after reading.",
    inputSchema: z.object({
      clear: z.boolean().optional(),
      failedOnly: z
        .boolean()
        .optional()
        .describe("Only failed requests and HTTP status >= 400."),
      limit: z.number().int().optional().describe("Default 100, max 400."),
      tabId: tabIdField,
      urlIncludes: z.string().optional(),
    }),
  },

  browser_network_response_body: {
    annotations: { readOnlyHint: true },
    description:
      "Fetch the response body of a captured network request by its id from browser_network_requests. Text bodies are returned as-is (truncated to maxChars); binary bodies are described, not returned.",
    inputSchema: z.object({
      maxChars: z.number().int().optional(),
      requestId: z.string().min(1),
      tabId: tabIdField,
    }),
  },
};
