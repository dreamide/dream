import { type RefObject, useLayoutEffect, useState } from "react";

// Only the visible workspace needs measurements. Retain the last size while
// hidden so a zero-width container never replaces the user's preferred width.
export function useWorkspaceWidth(
  active: boolean,
  horizontalPanelsRef: RefObject<HTMLDivElement | null>,
) {
  const [workspaceWidth, setWidth] = useState(0);
  useLayoutEffect(() => {
    const host = horizontalPanelsRef.current;
    if (!active || !host) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0)
        setWidth(entry.contentRect.width);
    });
    observer.observe(host);
    return () => observer.disconnect();
  }, [active, horizontalPanelsRef]);
  return workspaceWidth;
}
