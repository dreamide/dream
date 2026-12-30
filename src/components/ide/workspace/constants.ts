import { DEFAULT_PANEL_SIZES } from "@/lib/ide-defaults";
import type { BrowserTabState } from "@/types/ide";

export const CHAT_PANEL_MIN_WIDTH_PX = 450;
export const WORKSPACE_VIEWPORT_BACKGROUND =
  "light-dark(var(--surface-50), var(--surface-900))";
export const BROWSER_PANEL_DEFAULT_WIDTH_PX =
  DEFAULT_PANEL_SIZES.rightPanelWidth;
export const BROWSER_PANEL_MIN_WIDTH_PX = 320;
export const CHAT_PANEL_MIN_HEIGHT_PX = 180;
export const PANEL_RESIZE_HANDLE_SIZE_PX = 1;
export const PANEL_EDGE_PADDING_PX = 8;
export const WORKSPACE_SIDE_NAV_WIDTH_PX = 48;
/** The Chats view's sidebar, the window's full left column. */
export const SIDEBAR_WIDTH_PX = 288;
/**
 * The Chats sidebar's column. The header paints the same column behind its
 * arrows and view switcher, so the sidebar reads as running the window's
 * full height.
 */
export const SIDEBAR_COLUMN_CLASS_NAME =
  "flex h-full w-full flex-col overflow-hidden border-border border-e";
export const NEW_CHAT_BUTTON_CLASS_NAME =
  "text-muted-foreground hover:bg-surface-200/60 hover:text-foreground focus-visible:bg-surface-200/60 focus-visible:text-foreground active:bg-surface-200 active:text-foreground active:duration-0 dark:hover:bg-surface-800/60 dark:focus-visible:bg-surface-800/60 dark:active:bg-surface-800";
export const EMPTY_TERMINAL_SESSION_IDS: string[] = [];
export const EMPTY_BROWSER_TABS: BrowserTabState[] = [];
export const CHAT_HISTORY_PANEL_DEFAULT_WIDTH_PX = 400;
export const CHAT_HISTORY_PANEL_MAX_WIDTH_PX = 500;
export const CHAT_HISTORY_PANEL_MIN_WIDTH_PX = 200;

/** Duration (ms) for panel slide animations. */
export const PANEL_TRANSITION_MS = 200;
// Intentionally animates only compositor-friendly properties (transform,
// opacity). Animating `width` here forces a relayout + repaint of the entire
// workspace on every animation frame, which is visibly janky on large
// (e.g. 4K) windows — the surrounding content now reflows once (width snaps)
// while the panel itself still slides in/out via transform.
export const SLIDING_PANEL_TRANSITION = `transform ${PANEL_TRANSITION_MS}ms cubic-bezier(0.4, 0, 0.2, 1), opacity ${PANEL_TRANSITION_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`;
// The main right panel reserves flex layout space. If that slot snaps open
// while only the inner panel transforms, Windows Chromium tends to paint the
// chat reflow and panel slide as separate, visibly uneven steps. Animate the
// reserved width here so open/close follows the same path as manual resizing.
export const RESERVED_SLIDING_PANEL_TRANSITION = `width ${PANEL_TRANSITION_MS}ms cubic-bezier(0.4, 0, 0.2, 1), transform ${PANEL_TRANSITION_MS}ms cubic-bezier(0.4, 0, 0.2, 1), opacity ${PANEL_TRANSITION_MS}ms cubic-bezier(0.4, 0, 0.2, 1)`;
// Keep the active chat, a small recent set, and every actively streaming chat.
// Open split-view chats are retained separately by useMountedProjectChats.
export const CHAT_KEEP_ALIVE_LIMIT = 3;

export const clampChatHistoryPanelWidth = (width: number) =>
  Math.max(
    CHAT_HISTORY_PANEL_MIN_WIDTH_PX,
    Math.min(CHAT_HISTORY_PANEL_MAX_WIDTH_PX, width),
  );
