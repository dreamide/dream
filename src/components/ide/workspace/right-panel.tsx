import { type ReactNode, useEffect, useRef } from "react";
import { useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import {
  BROWSER_PANEL_MIN_WIDTH_PX,
  CHAT_PANEL_MIN_WIDTH_PX,
  PANEL_EDGE_PADDING_PX,
  PANEL_RESIZE_HANDLE_SIZE_PX,
  RESERVED_SLIDING_PANEL_TRANSITION,
} from "./constants";
import { WorkspaceSlidingPanel } from "./sliding-panel";

const RIGHT_PANEL_SURFACE_CLASSES =
  "overflow-hidden rounded-lg border border-surface-300 dark:border-surface-700 bg-background text-foreground shadow-md";

// Expanded, the surface loses its frame and the headers blend into the
// workspace. The area under each view's header (marked data-right-panel-body)
// becomes the card: its top border takes over the header's bottom line, and
// it gets a full border with rounded corners. The ring paints the header
// color into the corners outside the curves, hiding the header's line at the
// top ones; elsewhere it falls on the header itself or is clipped. Each body
// clips its own content (overflow), so nothing paints over the corner; the
// browser's <webview> fills its box.
const EXPANDED_BODY_CLASSES = [
  "[&_[data-right-panel-body]]:-mt-px",
  "[&_[data-right-panel-body]]:rounded-lg",
  "[&_[data-right-panel-body]]:border",
  "[&_[data-right-panel-body]]:border-surface-200",
  "dark:[&_[data-right-panel-body]]:border-surface-800",
  "[&_[data-right-panel-body]]:ring-4",
  "[&_[data-right-panel-body]]:ring-surface-50",
  "dark:[&_[data-right-panel-body]]:ring-surface-900",
].join(" ");

interface WorkspaceRightPanelProps {
  children: ReactNode;
  chatCount?: number;
  /** Leave room for all columns before the chat stack needs to scroll. */
  fitChatColumns?: boolean;
  leftChromeWidth?: number;
  onResizeEnd: (width: number) => void;
  open: boolean;
  panelExpanded: boolean;
  rightRailWidth: number;
  width: number;
  workspaceWidth: number;
}

/** Code and Bots share the surface, resize handle and expanded layout. */
export function WorkspaceRightPanel({
  children,
  chatCount = 1,
  fitChatColumns = false,
  leftChromeWidth = 0,
  onResizeEnd,
  open,
  panelExpanded,
  rightRailWidth,
  width,
  workspaceWidth,
}: WorkspaceRightPanelProps) {
  const baseColor = useUiStore((state) => state.baseColor);
  const measured = useRef(false);
  useEffect(() => {
    if (workspaceWidth > 0) measured.current = true;
  }, [workspaceWidth]);

  // Expanding covers the chats and left rail, leaving the right rail usable.
  const available = workspaceWidth - rightRailWidth;
  const shared = available - leftChromeWidth - PANEL_RESIZE_HANDLE_SIZE_PX;
  const chatWidth =
    CHAT_PANEL_MIN_WIDTH_PX * (fitChatColumns ? Math.max(1, chatCount) : 1);
  const maxWidth = Math.max(
    BROWSER_PANEL_MIN_WIDTH_PX,
    panelExpanded ? available : shared - PANEL_EDGE_PADDING_PX - chatWidth,
  );
  const equalize = () => {
    if (!open || panelExpanded || !workspaceWidth) return;
    // Double-click gives the panel the same share as one chat column.
    onResizeEnd(
      Math.max(
        BROWSER_PANEL_MIN_WIDTH_PX,
        Math.min(maxWidth, shared / (Math.max(1, chatCount) + 1)),
      ),
    );
  };

  return (
    <WorkspaceSlidingPanel
      className={cn(panelExpanded && "left-0 z-50")}
      // Expanded, the panel floats over the chats, so it paints the workspace
      // color into its left and bottom gutters.
      contentClassName={cn(
        "flex flex-col pb-2",
        !panelExpanded && "pt-2",
        panelExpanded && "bg-surface-50 pl-2 dark:bg-surface-900",
      )}
      contentMinWidth={BROWSER_PANEL_MIN_WIDTH_PX}
      handleVisible={!panelExpanded}
      maxWidth={maxWidth}
      minWidth={BROWSER_PANEL_MIN_WIDTH_PX}
      onHandleDoubleClick={equalize}
      onResizeEnd={onResizeEnd}
      open={open}
      reserveSpace={!panelExpanded}
      side="right"
      transition={measured.current ? RESERVED_SLIDING_PANEL_TRANSITION : "none"}
      width={panelExpanded ? maxWidth : width}
    >
      <div
        className={cn(
          RIGHT_PANEL_SURFACE_CLASSES,
          "relative min-h-0 flex-1",
          panelExpanded &&
            cn("rounded-none border-0 shadow-none", EXPANDED_BODY_CLASSES),
        )}
        data-base-color={baseColor === "neutral" ? undefined : baseColor}
      >
        {children}
      </div>
    </WorkspaceSlidingPanel>
  );
}
