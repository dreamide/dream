import { promises as fs } from "node:fs";
import path from "node:path";
import {
  buildEvaluateScript,
  buildFileInputLookupExpression,
  buildFocusForTypingScript,
  buildLocateForPointerScript,
  buildProgrammaticClickScript,
  buildScrollScript,
  buildSelectOptionScript,
  buildSnapshotScript,
  buildWaitForScript,
  DEFAULT_SNAPSHOT_MAX_CHARS,
} from "./browser-page-scripts.js";
import {
  browserToolSpecs,
  WAIT_FOR_DEFAULT_TIMEOUT_MS,
  WAIT_FOR_MAX_TIMEOUT_MS,
} from "./browser-tool-specs.js";

const SCREENSHOT_MAX_WIDTH = 1280;
const SCREENSHOT_JPEG_QUALITY = 80;
const KEY_EVENT_DELAY_MS = 8;

// ---------------------------------------------------------------------------
// Result helpers
// ---------------------------------------------------------------------------

const textResult = (value) => ({
  content: [
    {
      text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      type: "text",
    },
  ],
});

export const errorResult = (message) => ({
  content: [{ text: message, type: "text" }],
  isError: true,
});

export const toErrorMessage = (error) =>
  error instanceof Error ? error.message : String(error);

const withErrors = (handler) => async (args, extra) => {
  try {
    return await handler(args ?? {}, extra);
  } catch (error) {
    return errorResult(toErrorMessage(error));
  }
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const describeLoadFailure = (failure) =>
  failure
    ? `Navigation problem: ${failure.errorDescription ?? "unknown error"}${
        failure.errorCode ? ` (code ${failure.errorCode})` : ""
      }${failure.url ? ` for ${failure.url}` : ""}`
    : null;

const guestSummary = (guest, tabId) => ({
  canGoBack:
    guest.navigationHistory?.canGoBack?.() ?? guest.canGoBack?.() ?? false,
  canGoForward:
    guest.navigationHistory?.canGoForward?.() ??
    guest.canGoForward?.() ??
    false,
  loading: guest.isLoading(),
  tabId,
  title: guest.getTitle(),
  url: guest.getURL(),
});

export const normalizeAgentUrl = (input) => {
  const value = String(input ?? "").trim();
  if (!value) {
    return null;
  }
  // A real scheme is followed by "//" (http, file, chrome...) or is one of
  // the schemeless-authority forms. Plain "localhost:3000" is host:port.
  if (
    /^[a-z][a-z0-9+.-]*:\/\//i.test(value) ||
    /^(about|blob|data|javascript|mailto|view-source):/i.test(value)
  ) {
    return value;
  }
  if (
    /^localhost(:\d+)?([/?#]|$)/i.test(value) ||
    /^\d{1,3}(\.\d{1,3}){3}/.test(value)
  ) {
    return `http://${value}`;
  }
  return `https://${value}`;
};

// ---------------------------------------------------------------------------
// Keyboard helpers
// ---------------------------------------------------------------------------

const KEY_ALIASES = {
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  arrowup: "Up",
  backspace: "Backspace",
  delete: "Delete",
  down: "Down",
  end: "End",
  enter: "Return",
  esc: "Escape",
  escape: "Escape",
  home: "Home",
  left: "Left",
  pagedown: "PageDown",
  pageup: "PageUp",
  return: "Return",
  right: "Right",
  space: "Space",
  tab: "Tab",
  up: "Up",
};

export const parseKeyCombo = (combo) => {
  const parts = String(combo ?? "")
    .split("+")
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length === 0) {
    throw new Error('A key is required, e.g. "Enter" or "Control+A".');
  }
  const modifiers = [];
  let key = parts[parts.length - 1];
  for (const part of parts.slice(0, -1)) {
    const lower = part.toLowerCase();
    if (lower === "ctrl" || lower === "control") modifiers.push("control");
    else if (lower === "shift") modifiers.push("shift");
    else if (lower === "alt" || lower === "option") modifiers.push("alt");
    else if (
      lower === "meta" ||
      lower === "cmd" ||
      lower === "command" ||
      lower === "super"
    )
      modifiers.push("meta");
    else throw new Error(`Unknown modifier "${part}".`);
  }
  const alias = KEY_ALIASES[key.toLowerCase()];
  if (alias) {
    key = alias;
  } else if (
    key.length === 1 &&
    modifiers.length === 0 &&
    /[A-Z]/.test(key) &&
    key !== key.toLowerCase()
  ) {
    modifiers.push("shift");
  }
  return { key, modifiers };
};

const sendKey = async (guest, combo) => {
  const { key, modifiers } = parseKeyCombo(combo);
  const isPrintable = key.length === 1;
  guest.sendInputEvent({ keyCode: key, modifiers, type: "keyDown" });
  if (isPrintable || key === "Return" || key === "Space" || key === "Tab") {
    const char =
      key === "Return"
        ? "\r"
        : key === "Space"
          ? " "
          : key === "Tab"
            ? "\t"
            : key;
    guest.sendInputEvent({ keyCode: char, modifiers, type: "char" });
  }
  guest.sendInputEvent({ keyCode: key, modifiers, type: "keyUp" });
  await sleep(KEY_EVENT_DELAY_MS);
};

const typeText = async (guest, text) => {
  for (const char of String(text)) {
    if (char === "\n") {
      await sendKey(guest, "Enter");
      continue;
    }
    guest.sendInputEvent({ keyCode: char, type: "keyDown" });
    guest.sendInputEvent({ keyCode: char, type: "char" });
    guest.sendInputEvent({ keyCode: char, type: "keyUp" });
    await sleep(KEY_EVENT_DELAY_MS);
  }
};

const clickAt = async (
  guest,
  x,
  y,
  { button = "left", clickCount = 1 } = {},
) => {
  const zoom = guest.getZoomFactor?.() ?? 1;
  const px = Math.round(x * zoom);
  const py = Math.round(y * zoom);
  guest.sendInputEvent({ type: "mouseMove", x: px, y: py });
  await sleep(KEY_EVENT_DELAY_MS);
  for (let index = 1; index <= clickCount; index += 1) {
    guest.sendInputEvent({
      button,
      clickCount: index,
      type: "mouseDown",
      x: px,
      y: py,
    });
    guest.sendInputEvent({
      button,
      clickCount: index,
      type: "mouseUp",
      x: px,
      y: py,
    });
  }
  await sleep(KEY_EVENT_DELAY_MS);
};

/**
 * @param {object} options
 * @param {object|null} options.bridge - main-process browser agent bridge
 * @param {string|(() => string|null)} options.projectId - the project whose
 *   browser tabs these tools drive, or a resolver evaluated per call (used by
 *   the shared HTTP endpoint, where the project depends on the running turn).
 */
export const createBrowserToolDefinitions = ({ bridge, projectId }) => {
  const resolveProjectId = () => {
    const resolved = typeof projectId === "function" ? projectId() : projectId;
    if (typeof resolved !== "string" || resolved.length === 0) {
      throw new Error(
        "No Dream project is associated with this agent turn, so its browser cannot be used.",
      );
    }
    return resolved;
  };

  /** The bridge, bound to whichever project this call belongs to. */
  const requireBridge = () => {
    if (!bridge) {
      throw new Error("The Dream browser is not available in this session.");
    }
    return {
      getConsoleEntries: (guest, options) =>
        bridge.getConsoleEntries(guest, options),
      getGuest: (tabId) => bridge.getGuest(resolveProjectId(), tabId),
      getNetworkEntries: (guest, options) =>
        bridge.getNetworkEntries(guest, options),
      getResponseBody: (guest, requestId) =>
        bridge.getResponseBody(guest, requestId),
      setFileInputFiles: (guest, expression, files) =>
        bridge.setFileInputFiles(guest, expression, files),
      sendCommand: (type, payload) =>
        bridge.sendCommand(resolveProjectId(), type, payload),
      waitForGuest: (tabId, timeoutMs) =>
        bridge.waitForGuest(resolveProjectId(), tabId, timeoutMs),
      waitForLoad: (guest, options) => bridge.waitForLoad(guest, options),
    };
  };

  /**
   * The tab a call without a tabId means: the one the agent used last (it
   * may be in the background), else the tab on screen.
   */
  const resolveTabId = async (tabId) => {
    if (tabId) {
      return tabId;
    }
    const result = await requireBridge().sendCommand("list-tabs");
    const tabs = result?.tabs ?? [];
    const active =
      tabs.find((tab) => tab.id === result?.agentTabId) ??
      tabs.find((tab) => tab.active) ??
      tabs[0];
    if (!active) {
      throw new Error(
        "No browser tab is open. Use browser_open_tab to open one first.",
      );
    }
    return active.id;
  };

  /**
   * Make sure the tab's guest is mounted, then return the live guest
   * webContents. The renderer mounts it in the background; the user's view
   * does not change.
   */
  const acquireGuest = async (tabId) => {
    const resolvedTabId = await resolveTabId(tabId);
    const existing = requireBridge().getGuest(resolvedTabId);
    if (existing) {
      return { guest: existing, tabId: resolvedTabId };
    }
    const shown = await requireBridge().sendCommand("show-tab", {
      tabId: resolvedTabId,
    });
    if (!shown?.url) {
      throw new Error(
        `Tab ${resolvedTabId} has no URL yet. Use browser_navigate with a url to load a page.`,
      );
    }
    const guest = await requireBridge().waitForGuest(resolvedTabId);
    return { guest, tabId: resolvedTabId };
  };

  const settleAndSummarize = async (guest, tabId, { extra } = {}) => {
    const failure = await requireBridge().waitForLoad(guest);
    const summary = guestSummary(guest, tabId);
    const problem = describeLoadFailure(failure);
    return textResult({
      ...summary,
      ...(problem ? { warning: problem } : {}),
      ...(extra ?? {}),
    });
  };

  const locateForPointer = async (guest, locator) => {
    const located = await guest.executeJavaScript(
      buildLocateForPointerScript(locator),
      true,
    );
    if (!located || located.error) {
      throw new Error(located?.error ?? "Could not locate element.");
    }
    return located;
  };

  /** Project root reported by the renderer, for path-restricted tools. */
  const getProjectPath = async () => {
    const result = await requireBridge().sendCommand("list-tabs");
    return typeof result?.projectPath === "string" && result.projectPath
      ? result.projectPath
      : null;
  };

  const tabHandlers = tabHandlersFor({
    requireBridge,
    acquireGuest,
    resolveTabId,
    settleAndSummarize,
  });

  const pageHandlers = pageHandlersFor({
    requireBridge,
    acquireGuest,
    locateForPointer,
    getProjectPath,
  });

  const inspectionHandlers = inspectionHandlersFor({
    requireBridge,
    acquireGuest,
  });
  const handlers = { ...tabHandlers, ...pageHandlers, ...inspectionHandlers };
  for (const name of Object.keys(browserToolSpecs)) {
    if (!handlers[name]) throw new Error(`Missing browser handler for ${name}`);
  }
  const tools = Object.fromEntries(
    Object.entries(browserToolSpecs).map(([name, spec]) => [
      name,
      { ...spec, handler: handlers[name] },
    ]),
  );

  // Report start/finish of every tool so the browser panel can show that an
  // agent is driving it. Errors still flow back as tool results.
  for (const [name, def] of Object.entries(tools)) {
    const inner = def.handler;
    def.handler = async (args, extra) => {
      let endActivity = () => {};
      try {
        endActivity = bridge?.beginActivity
          ? bridge.beginActivity(resolveProjectIdOrNull(), name)
          : endActivity;
      } catch {
        // Activity is cosmetic; never block the tool on it.
      }
      try {
        return await inner(args, extra);
      } finally {
        endActivity();
      }
    };
  }

  function resolveProjectIdOrNull() {
    try {
      return resolveProjectId();
    } catch {
      return null;
    }
  }

  return tools;
};
const isPathInside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
};

const formatNetworkEntry = (entry) => {
  const status = entry.failed
    ? `FAILED${entry.error ? ` ${entry.error}` : ""}${entry.canceled ? " (canceled)" : ""}`
    : entry.status === null
      ? "pending"
      : String(entry.status);
  const timing =
    typeof entry.durationMs === "number" ? ` ${entry.durationMs}ms` : "";
  const size =
    typeof entry.encodedBytes === "number" ? ` ${entry.encodedBytes}B` : "";
  const cache = entry.fromCache ? " (cache)" : "";
  return `[${entry.id}] ${entry.method ?? "?"} ${entry.url} → ${status} ${entry.resourceType ?? ""}${timing}${size}${cache}`.replace(
    /\s+$/,
    "",
  );
};

function tabHandlersFor({
  requireBridge,
  acquireGuest,
  resolveTabId,
  settleAndSummarize,
}) {
  return {
    browser_list_tabs: withErrors(async () => {
      const result = await requireBridge().sendCommand("list-tabs");
      return textResult({
        agentTabId: result?.agentTabId ?? null,
        panelOpen: Boolean(result?.panelOpen),
        tabs: (result?.tabs ?? []).map((tab) => ({
          ...tab,
          mounted: Boolean(requireBridge().getGuest(tab.id)),
        })),
      });
    }),
    browser_open_tab: withErrors(async ({ url }) => {
      const normalized = normalizeAgentUrl(url);
      if (!normalized) {
        return errorResult("A url is required.");
      }
      const opened = await requireBridge().sendCommand("open-tab", {
        url: normalized,
      });
      const tabId = opened?.tabId;
      if (!tabId) {
        return errorResult("The browser panel did not report a new tab.");
      }
      const guest = await requireBridge().waitForGuest(tabId);
      return settleAndSummarize(guest, tabId, {
        extra: { reusedEmptyTab: Boolean(opened?.reused) },
      });
    }),
    browser_navigate: withErrors(async ({ tabId, url }) => {
      const normalized = normalizeAgentUrl(url);
      if (!normalized) {
        return errorResult("A url is required.");
      }
      const resolvedTabId = await resolveTabId(tabId);
      const existing = requireBridge().getGuest(resolvedTabId);
      if (existing) {
        // Mounted already: mark it as the agent's (or bring it to the front
        // when the user follows the agent) and drive the guest directly.
        // The renderer's did-navigate listeners keep tab state in sync.
        await requireBridge().sendCommand("show-tab", {
          tabId: resolvedTabId,
        });
        void existing.loadURL(normalized).catch(() => {
          // did-fail-load reports the failure through waitForLoad.
        });
        return settleAndSummarize(existing, resolvedTabId);
      }
      // The tab is not mounted (empty URL, or not yet the agent's): let the renderer
      // set the URL, which mounts the <webview> and starts the load itself.
      await requireBridge().sendCommand("show-tab", {
        tabId: resolvedTabId,
        url: normalized,
      });
      const guest = await requireBridge().waitForGuest(resolvedTabId);
      return settleAndSummarize(guest, resolvedTabId);
    }),
    browser_go_back: withErrors(async ({ tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      const canGoBack =
        guest.navigationHistory?.canGoBack?.() ?? guest.canGoBack?.();
      if (!canGoBack) {
        return errorResult("This tab has no previous page.");
      }
      if (guest.navigationHistory?.goBack) guest.navigationHistory.goBack();
      else guest.goBack();
      return settleAndSummarize(guest, resolvedTabId);
    }),
    browser_go_forward: withErrors(async ({ tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      const canGoForward =
        guest.navigationHistory?.canGoForward?.() ?? guest.canGoForward?.();
      if (!canGoForward) {
        return errorResult("This tab has no next page.");
      }
      if (guest.navigationHistory?.goForward)
        guest.navigationHistory.goForward();
      else guest.goForward();
      return settleAndSummarize(guest, resolvedTabId);
    }),
    browser_reload: withErrors(async ({ ignoreCache, tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      if (ignoreCache) guest.reloadIgnoringCache();
      else guest.reload();
      return settleAndSummarize(guest, resolvedTabId);
    }),
    browser_activate_tab: withErrors(async ({ tabId }) => {
      const result = await requireBridge().sendCommand("show-tab", {
        activate: true,
        tabId,
      });
      return textResult(result ?? { tabId });
    }),
    browser_close_tab: withErrors(async ({ tabId }) => {
      const result = await requireBridge().sendCommand("close-tab", {
        tabId,
      });
      return textResult(result ?? { closed: tabId });
    }),
  };
}

function pageHandlersFor({
  requireBridge,
  acquireGuest,
  locateForPointer,
  getProjectPath,
}) {
  return {
    browser_snapshot: withErrors(async ({ maxChars, selector, tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      await requireBridge().waitForLoad(guest, { timeoutMs: 5_000 });
      const snapshot = await guest.executeJavaScript(
        buildSnapshotScript({ maxChars, selector }),
        true,
      );
      if (!snapshot || snapshot.error) {
        return errorResult(snapshot?.error ?? "Snapshot failed.");
      }
      const header = [
        `tab: ${resolvedTabId}`,
        `url: ${snapshot.url}`,
        `title: ${snapshot.title}`,
        `viewport: ${snapshot.viewport.width}x${snapshot.viewport.height}, scrollY ${snapshot.scroll.y}/${snapshot.scroll.height}`,
        snapshot.truncated
          ? `note: outline truncated at ${maxChars ?? DEFAULT_SNAPSHOT_MAX_CHARS} chars; pass a selector or larger maxChars for more`
          : null,
        "",
      ].filter((line) => line !== null);
      return textResult([...header, ...snapshot.lines].join("\n"));
    }),
    browser_screenshot: withErrors(async ({ tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      await requireBridge().waitForLoad(guest, { timeoutMs: 5_000 });
      let image = await guest.capturePage();
      if (!image || image.isEmpty()) {
        return errorResult(
          "Screenshot came back empty. The browser panel may be hidden or the window minimized.",
        );
      }
      const { width, height } = image.getSize();
      if (width > SCREENSHOT_MAX_WIDTH) {
        image = image.resize({ width: SCREENSHOT_MAX_WIDTH });
      }
      const size = image.getSize();
      return {
        content: [
          {
            text: `tab ${resolvedTabId} · ${guest.getURL()} · captured ${width}x${height}${
              size.width !== width
                ? `, scaled to ${size.width}x${size.height}`
                : ""
            }`,
            type: "text",
          },
          {
            data: image.toJPEG(SCREENSHOT_JPEG_QUALITY).toString("base64"),
            mimeType: "image/jpeg",
            type: "image",
          },
        ],
      };
    }),
    browser_hover: withErrors(async ({ ref, selector, tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      const located = await locateForPointer(guest, { ref, selector });
      if (!located.inViewport) {
        return errorResult(
          "Element is outside the viewport even after scrolling; cannot hover it.",
        );
      }
      const zoom = guest.getZoomFactor?.() ?? 1;
      guest.sendInputEvent({
        type: "mouseMove",
        x: Math.round(located.x * zoom),
        y: Math.round(located.y * zoom),
      });
      await sleep(150);
      return textResult({
        covered: located.covered,
        hovered: located.element,
        tabId: resolvedTabId,
      });
    }),
    browser_upload_file: withErrors(async ({ paths, ref, selector, tabId }) => {
      const projectPath = await getProjectPath();
      if (!projectPath) {
        return errorResult("The project path is unknown; cannot upload.");
      }
      const resolved = [];
      for (const rawPath of paths) {
        const absolute = path.resolve(projectPath, String(rawPath));
        if (!isPathInside(projectPath, absolute)) {
          return errorResult(
            `Path "${rawPath}" is outside the project root and cannot be uploaded.`,
          );
        }
        try {
          const stats = await fs.stat(absolute);
          if (!stats.isFile()) {
            return errorResult(`"${rawPath}" is not a file.`);
          }
        } catch {
          return errorResult(`File not found: ${rawPath}`);
        }
        resolved.push(absolute);
      }
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      const located = await guest.executeJavaScript(
        buildLocateForPointerScript({ ref, selector }),
        true,
      );
      if (!located || located.error) {
        return errorResult(located?.error ?? "Could not locate element.");
      }
      if (located.element?.tag !== "input") {
        return errorResult(
          `Element is a <${located.element?.tag}>, not an <input type="file">.`,
        );
      }
      await requireBridge().setFileInputFiles(
        guest,
        buildFileInputLookupExpression({ ref, selector }),
        resolved,
      );
      return textResult({
        files: resolved,
        input: located.element,
        tabId: resolvedTabId,
      });
    }),
    browser_click: withErrors(
      async ({ button, doubleClick, ref, selector, tabId }) => {
        const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
        const locator = { ref, selector };
        const located = await locateForPointer(guest, locator);
        let method = "pointer";
        if (located.inViewport && !located.covered) {
          await clickAt(guest, located.x, located.y, {
            button: button ?? "left",
            clickCount: doubleClick ? 2 : 1,
          });
        } else {
          const fallback = await guest.executeJavaScript(
            buildProgrammaticClickScript(locator),
            true,
          );
          if (fallback?.error) {
            return errorResult(fallback.error);
          }
          method = located.covered
            ? `element.click() (pointer target covered by ${located.coveredBy?.tag ?? "another element"})`
            : "element.click() (element off-screen)";
        }
        // Clicks often trigger navigation; give it a moment to start.
        await sleep(100);
        const failure = await requireBridge().waitForLoad(guest, {
          timeoutMs: 5_000,
        });
        return textResult({
          clicked: located.element,
          method,
          ...guestSummary(guest, resolvedTabId),
          ...(describeLoadFailure(failure)
            ? { warning: describeLoadFailure(failure) }
            : {}),
        });
      },
    ),
    browser_type: withErrors(
      async ({ clear, ref, selector, submit, tabId, text }) => {
        const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
        const focused = await guest.executeJavaScript(
          buildFocusForTypingScript(
            { ref, selector },
            { clear: Boolean(clear) },
          ),
          true,
        );
        if (!focused || focused.error) {
          return errorResult(focused?.error ?? "Could not focus element.");
        }
        if (!focused.focused) {
          // Some frameworks refuse programmatic focus; a real click gets it.
          const located = await locateForPointer(guest, { ref, selector });
          if (located.inViewport && !located.covered) {
            await clickAt(guest, located.x, located.y);
          }
          if (clear) {
            await sendKey(
              guest,
              process.platform === "darwin" ? "Meta+a" : "Control+a",
            );
          }
        }
        if (clear) {
          await sendKey(guest, "Backspace");
        }
        await typeText(guest, text);
        if (submit) {
          await sendKey(guest, "Enter");
          await sleep(100);
        }
        const failure = submit
          ? await requireBridge().waitForLoad(guest, { timeoutMs: 5_000 })
          : null;
        return textResult({
          typed: text.length,
          into: focused.element,
          ...guestSummary(guest, resolvedTabId),
          ...(describeLoadFailure(failure)
            ? { warning: describeLoadFailure(failure) }
            : {}),
        });
      },
    ),
    browser_press_key: withErrors(async ({ key, tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      await sendKey(guest, key);
      await sleep(100);
      const failure = await requireBridge().waitForLoad(guest, {
        timeoutMs: 5_000,
      });
      return textResult({
        pressed: key,
        ...guestSummary(guest, resolvedTabId),
        ...(describeLoadFailure(failure)
          ? { warning: describeLoadFailure(failure) }
          : {}),
      });
    }),
    browser_select_option: withErrors(
      async ({ ref, selector, tabId, values }) => {
        const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
        const result = await guest.executeJavaScript(
          buildSelectOptionScript({ ref, selector }, values),
          true,
        );
        if (!result || result.error) {
          return errorResult(result?.error ?? "Select failed.");
        }
        return textResult({ ...result, tabId: resolvedTabId });
      },
    ),
    browser_scroll: withErrors(
      async ({ deltaX, deltaY, ref, selector, tabId }) => {
        const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
        const result = await guest.executeJavaScript(
          buildScrollScript({ deltaX, deltaY, ref, selector }),
          true,
        );
        if (!result || result.error) {
          return errorResult(result?.error ?? "Scroll failed.");
        }
        return textResult({ ...result, tabId: resolvedTabId });
      },
    ),
    browser_wait_for: withErrors(
      async ({ selector, tabId, text, timeoutMs, urlIncludes }) => {
        if (!selector && !text && !urlIncludes) {
          return errorResult(
            "Provide at least one of selector, text or urlIncludes.",
          );
        }
        const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
        const limit = Math.min(
          Math.max(Number(timeoutMs) || WAIT_FOR_DEFAULT_TIMEOUT_MS, 100),
          WAIT_FOR_MAX_TIMEOUT_MS,
        );
        const deadline = Date.now() + limit;
        const script = buildWaitForScript({ selector, text, urlIncludes });
        let last = null;
        while (Date.now() < deadline) {
          if (guest.isDestroyed()) {
            return errorResult("Browser tab was closed.");
          }
          try {
            last = await guest.executeJavaScript(script, true);
          } catch {
            last = { ready: false, reason: "navigating" };
          }
          if (last?.error) {
            return errorResult(last.error);
          }
          if (last?.ready) {
            return textResult({
              ...last,
              tabId: resolvedTabId,
              waited: true,
            });
          }
          await sleep(150);
        }
        return errorResult(
          `Timed out after ${limit}ms waiting for ${
            last?.reason === "url"
              ? `URL to include ${JSON.stringify(urlIncludes)}`
              : last?.reason === "selector"
                ? `selector ${JSON.stringify(selector)}`
                : last?.reason === "text"
                  ? `text ${JSON.stringify(text)}`
                  : "the page"
          }. Current URL: ${guest.getURL()}`,
        );
      },
    ),
    browser_evaluate: withErrors(async ({ expression, tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      const result = await guest.executeJavaScript(
        buildEvaluateScript(expression),
        true,
      );
      if (!result?.ok) {
        return errorResult(
          `${result?.error ?? "Evaluation failed."}${result?.stack ? `\n${result.stack}` : ""}`,
        );
      }
      return textResult({ result: result.result, tabId: resolvedTabId });
    }),
  };
}

function inspectionHandlersFor({ requireBridge, acquireGuest }) {
  return {
    browser_console_logs: withErrors(async ({ clear, level, tabId }) => {
      const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
      const minimum =
        level === "error"
          ? 3
          : level === "warning"
            ? 2
            : level === "info"
              ? 1
              : 0;
      const order = { debug: 0, error: 3, info: 1, warning: 2 };
      const entries = requireBridge()
        .getConsoleEntries(guest, { clear: Boolean(clear) })
        .filter((entry) => (order[entry.level] ?? 1) >= minimum);
      if (entries.length === 0) {
        return textResult(
          `No console output captured for tab ${resolvedTabId}${level ? ` at level ${level} or above` : ""}.`,
        );
      }
      const lines = entries.map((entry) => {
        const time = new Date(entry.timestamp).toISOString().slice(11, 23);
        const source = entry.sourceId
          ? ` (${entry.sourceId}${entry.lineNumber ? `:${entry.lineNumber}` : ""})`
          : "";
        return `[${time}] ${entry.level.toUpperCase()} ${entry.message}${source}`;
      });
      return textResult(lines.join("\n"));
    }),
    browser_network_requests: withErrors(
      async ({ clear, failedOnly, limit, tabId, urlIncludes }) => {
        const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
        const { capturing, entries, reason } =
          await requireBridge().getNetworkEntries(guest, {
            clear: Boolean(clear),
          });
        const filtered = entries.filter(
          (entry) =>
            (!urlIncludes || String(entry.url).includes(urlIncludes)) &&
            (!failedOnly ||
              entry.failed ||
              (typeof entry.status === "number" && entry.status >= 400)),
        );
        const max = Math.min(Math.max(Number(limit) || 100, 1), 400);
        const shown = filtered.slice(-max);
        const lines = shown.map(formatNetworkEntry);
        const header = [
          `tab ${resolvedTabId}: ${filtered.length} request(s)${
            shown.length < filtered.length
              ? `, showing last ${shown.length}`
              : ""
          }`,
          capturing
            ? null
            : `note: live capture is unavailable${reason ? ` (${reason})` : ""}; entries may be incomplete`,
        ].filter(Boolean);
        return textResult(
          [...header, "", ...(lines.length ? lines : ["(none)"])].join("\n"),
        );
      },
    ),
    browser_network_response_body: withErrors(
      async ({ maxChars, requestId, tabId }) => {
        const { guest, tabId: resolvedTabId } = await acquireGuest(tabId);
        const { base64Encoded, body, entry } =
          await requireBridge().getResponseBody(guest, requestId);
        const limit = Math.min(
          Math.max(Number(maxChars) || 20_000, 200),
          200_000,
        );
        if (base64Encoded) {
          return textResult({
            binary: true,
            bytes: Math.floor((body?.length ?? 0) * 0.75),
            mimeType: entry?.mimeType,
            requestId,
            tabId: resolvedTabId,
            url: entry?.url,
          });
        }
        const text = String(body ?? "");
        return textResult(
          [
            `${entry?.method ?? ""} ${entry?.url ?? requestId} → ${entry?.status ?? "?"} ${entry?.mimeType ?? ""}`.trim(),
            text.length > limit
              ? `(${text.length} chars, truncated to ${limit})`
              : `(${text.length} chars)`,
            "",
            text.slice(0, limit),
          ].join("\n"),
        );
      },
    ),
  };
}
