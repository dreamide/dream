import {
  type CSSProperties,
  type PropsWithChildren,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { PanelResizeHandle } from "../ide-helpers";
import { PANEL_RESIZE_HANDLE_SIZE_PX } from "./constants";

type SlideSide = "left" | "right";

const withoutWidthTransition = (transition: string) =>
  transition
    // Split on top-level commas only: easing functions carry their own.
    .split(/,(?![^(]*\))/)
    .map((part) => part.trim())
    .filter((part) => part && !/^width\b/.test(part))
    .join(", ") || "none";

export interface WorkspaceSlidingPanelProps {
  className?: string;
  contentClassName?: string;
  contentMinWidth: number;
  contentStyle?: CSSProperties;
  /** Classes for the resize handle's 1px line. */
  handleClassName?: string;
  handleVisible?: boolean;
  maxWidth: number;
  minWidth: number;
  onHandleDoubleClick?: () => void;
  onResizeEnd?: (width: number) => void;
  open: boolean;
  /** Classes for the panel box itself, e.g. to let a shadow escape it. */
  panelClassName?: string;
  reserveSpace: boolean;
  side: SlideSide;
  slotRef?: RefObject<HTMLDivElement | null>;
  style?: CSSProperties;
  transition: string;
  width: number;
}

export const WorkspaceSlidingPanel = ({
  children,
  className,
  contentClassName,
  contentMinWidth,
  contentStyle,
  handleClassName,
  handleVisible = true,
  maxWidth,
  minWidth,
  onHandleDoubleClick,
  onResizeEnd,
  open,
  panelClassName,
  reserveSpace,
  side,
  slotRef,
  style,
  transition,
  width,
}: PropsWithChildren<WorkspaceSlidingPanelProps>) => {
  // A resize changes just this panel until pointer-up. Keep the latest width
  // across batched pointer events, including a move immediately before release.
  const drag = useRef<{ initial: number; width: number } | null>(null);
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const clamp = (value: number) =>
    Math.max(minWidth, Math.min(maxWidth, value));
  const liveWidth = open && handleVisible ? dragWidth : null;
  const panelWidth = clamp(liveWidth ?? width);
  const slotWidth =
    panelWidth + (handleVisible ? PANEL_RESIZE_HANDLE_SIZE_PX : 0);
  const closedTransform =
    side === "right" ? "translateX(100%)" : "translateX(-100%)";
  const slotTransition = liveWidth === null ? transition : "none";
  // Only the slot animates width, keeping the track against the edge.
  const trackTransition = withoutWidthTransition(slotTransition);

  useEffect(() => {
    if (!open || !handleVisible) {
      drag.current = null;
      setDragWidth(null);
    }
  }, [open, handleVisible]);

  const handleResizeStart = () => {
    drag.current = { initial: panelWidth, width: panelWidth };
    setDragWidth(panelWidth);
  };
  const handleResize = (delta: number) => {
    if (drag.current === null) return;
    drag.current.width = clamp(clamp(drag.current.width) + delta);
    setDragWidth(drag.current.width);
  };
  const handleResizeEnd = () => {
    if (drag.current === null) return;
    const { initial, width: finalWidth } = drag.current;
    drag.current = null;
    setDragWidth(null);
    if (open && handleVisible && finalWidth !== initial)
      onResizeEnd?.(clamp(finalWidth));
  };

  const handle = handleVisible ? (
    <PanelResizeHandle
      className={handleClassName}
      onDoubleClick={onHandleDoubleClick}
      onResize={handleResize}
      onResizeEnd={handleResizeEnd}
      onResizeStart={handleResizeStart}
      side={side === "right" ? "left" : "right"}
    />
  ) : null;

  const panel = (
    <div
      className={cn(
        "shrink-0 overflow-hidden",
        handleVisible ? "" : "min-w-0",
        panelClassName,
      )}
      style={{
        boxSizing: "border-box",
        maxWidth,
        minWidth: 0,
        width: panelWidth,
      }}
    >
      <div
        className={cn("h-full", contentClassName)}
        style={{ minWidth: contentMinWidth, ...contentStyle }}
      >
        {children}
      </div>
    </div>
  );

  return (
    <div
      aria-hidden={!open}
      className={cn(
        reserveSpace
          ? "relative z-10 h-full shrink-0 overflow-visible"
          : "absolute top-0 bottom-0 overflow-visible",
        className,
      )}
      data-sliding-panel-slot
      inert={!open}
      ref={slotRef}
      style={{
        opacity: open ? 1 : 0,
        pointerEvents: open ? "auto" : "none",
        transition: slotTransition,
        width: open ? slotWidth : 0,
        willChange: open ? "opacity" : undefined,
        ...style,
      }}
    >
      <div
        className={cn(
          "absolute top-0 bottom-0 flex",
          side === "right" ? "right-0" : "left-0",
        )}
        data-sliding-panel-track
        style={{
          transform: open ? "translateX(0)" : closedTransform,
          transition: trackTransition,
          width: slotWidth,
          willChange: open ? "transform" : undefined,
        }}
      >
        {side === "right" ? (
          <>
            {handle}
            {panel}
          </>
        ) : (
          <>
            {panel}
            {handle}
          </>
        )}
      </div>
    </div>
  );
};
