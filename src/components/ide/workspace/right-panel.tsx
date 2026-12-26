import { memo } from "react";
import { cn } from "@/lib/utils";
import type { ProjectConfig, RightPanelView } from "@/types/ide";
import { RightPanelViews } from "../right-panel-views";
import { BROWSER_PANEL_MIN_WIDTH_PX } from "./constants";
import { WorkspaceSlidingPanel } from "./sliding-panel";

export interface WorkspaceRightPanelProps {
  active: boolean;
  panelExpanded: boolean;
  maxWidth: number;
  onPanelExpandedChange: (expanded: boolean) => void;
  onCloseRightPanel: () => void;
  onResizeEnd: (width: number) => void;
  /** Double-click on the resize handle: size the panel to an equal share. */
  onHandleDoubleClick: () => void;
  open: boolean;
  project: ProjectConfig;
  rightPanelTransition: string;
  rightPanelView: RightPanelView;
  width: number;
}

const WorkspaceRightPanelImpl = ({
  active,
  panelExpanded,
  maxWidth,
  onPanelExpandedChange,
  onCloseRightPanel,
  onResizeEnd,
  onHandleDoubleClick,
  open,
  project,
  rightPanelTransition,
  rightPanelView,
  width,
}: WorkspaceRightPanelProps) => (
  <WorkspaceSlidingPanel
    className={cn(panelExpanded && "left-0 z-50")}
    // Expanded, the panel floats over the chats, so it paints the workspace
    // color into its left and bottom gutters.
    contentClassName={cn(
      "pb-2",
      panelExpanded && "bg-surface-50 pl-2 dark:bg-surface-900",
    )}
    contentMinWidth={BROWSER_PANEL_MIN_WIDTH_PX}
    handleVisible={!panelExpanded}
    maxWidth={maxWidth}
    minWidth={BROWSER_PANEL_MIN_WIDTH_PX}
    onHandleDoubleClick={onHandleDoubleClick}
    onResizeEnd={onResizeEnd}
    open={open}
    reserveSpace={!panelExpanded}
    side="right"
    transition={rightPanelTransition}
    width={width}
  >
    <RightPanelViews
      active={active}
      panelExpanded={panelExpanded}
      onClosePanel={onCloseRightPanel}
      onTogglePanelExpanded={() => onPanelExpandedChange(!panelExpanded)}
      open={open}
      project={project}
      rightPanelView={rightPanelView}
    />
  </WorkspaceSlidingPanel>
);

export const WorkspaceRightPanel = memo(WorkspaceRightPanelImpl);
WorkspaceRightPanel.displayName = "WorkspaceRightPanel";
