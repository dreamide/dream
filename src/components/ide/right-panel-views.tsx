import { lazy, type ReactNode, Suspense, useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { hasDesktopApi } from "@/lib/electron";
import type { ProjectConfig } from "@/types/ide";
import { useHostAway } from "./connection/host-away-notice";
import { useIdeStore } from "./ide-store";
import type { RightPanelView } from "./ide-types";

const GitPanel = lazy(() =>
  import("./git-panel/panel").then((module) => ({
    default: module.GitPanel,
  })),
);

const BrowserPanel = lazy(() =>
  import("./browser-panel").then((module) => ({
    default: module.BrowserPanel,
  })),
);
const FileExplorerPanel = lazy(() =>
  import("./file-explorer-panel").then((module) => ({
    default: module.FileExplorerPanel,
  })),
);
const ProjectTerminalTabsPanel = lazy(() =>
  import("./terminal-panel").then((module) => ({
    default: module.ProjectTerminalTabsPanel,
  })),
);
const StashPanel = lazy(() =>
  import("./stash-panel").then((module) => ({
    default: module.StashPanel,
  })),
);

const RightPanelLoadingFallback = () => (
  <div className="flex h-full items-center justify-center">
    <Spinner className="text-muted-foreground" />
  </div>
);

export interface RightPanelViewsProps {
  active?: boolean;
  panelExpanded?: boolean;
  onClosePanel: () => void;
  onTogglePanelExpanded?: () => void;
  open: boolean;
  project: ProjectConfig;
  rightPanelView: RightPanelView;
}

const RightPanelViewSlot = ({
  active,
  children,
}: {
  active: boolean;
  children: ReactNode;
}) => (
  <div
    aria-hidden={!active}
    className="absolute inset-0 min-h-0 overflow-hidden"
    style={{
      pointerEvents: active ? "auto" : "none",
      visibility: active ? "visible" : "hidden",
    }}
  >
    {children}
  </div>
);

export const RightPanelViews = (props: RightPanelViewsProps) => {
  // The file tree loads once; when the project's host comes back it loads
  // again from scratch (what it tried while the host was away failed).
  const hostAway = useHostAway(props.project) !== null;
  const rightPanelView = props.rightPanelView;
  // Every visited view stays mounted. Terminals in particular must not be
  // torn down on a view switch: each xterm rebuild replays scrollback and
  // allocates a new WebGL context, and leaked contexts eventually force live
  // terminals onto the much slower DOM renderer.
  const [visitedPersistentViews, setVisitedPersistentViews] = useState(
    () => new Set<RightPanelView>(props.open ? [rightPanelView] : []),
  );
  // An agent can use the browser before the user ever opens it; its tabs
  // live in the browser view, so the view mounts (hidden) for them.
  const agentUsesBrowser = useIdeStore(
    (state) =>
      (state.agentBrowserTabIdsByProject[props.project.id]?.length ?? 0) > 0,
  );

  useEffect(() => {
    if (props.open) {
      setVisitedPersistentViews((visitedViews) => {
        if (visitedViews.has(rightPanelView)) {
          return visitedViews;
        }

        return new Set([...visitedViews, rightPanelView]);
      });
    }
  }, [props.open, rightPanelView]);

  return (
    <Suspense fallback={<RightPanelLoadingFallback />}>
      {visitedPersistentViews.has("git") ? (
        <RightPanelViewSlot active={rightPanelView === "git"}>
          <GitPanel
            key={props.project.id}
            project={props.project}
            active={
              Boolean(props.active) && props.open && rightPanelView === "git"
            }
            expanded={props.panelExpanded}
            onClosePanel={props.onClosePanel}
            onToggleExpanded={props.onTogglePanelExpanded}
          />
        </RightPanelViewSlot>
      ) : null}
      {visitedPersistentViews.has("explorer") ? (
        <RightPanelViewSlot active={rightPanelView === "explorer"}>
          <FileExplorerPanel
            key={hostAway ? "host-away" : "host-here"}
            active={props.active && props.open && rightPanelView === "explorer"}
            expanded={props.panelExpanded}
            onClosePanel={props.onClosePanel}
            onToggleExpanded={props.onTogglePanelExpanded}
            projectId={props.project.id}
          />
        </RightPanelViewSlot>
      ) : null}
      {/* The webview browser is the desktop window's; there is no
                host-owned browser for web clients yet. */}
      {(visitedPersistentViews.has("browser") || agentUsesBrowser) &&
      hasDesktopApi() ? (
        <RightPanelViewSlot active={rightPanelView === "browser"}>
          <BrowserPanel
            active={props.active && props.open && rightPanelView === "browser"}
            expanded={props.panelExpanded}
            onClosePanel={props.onClosePanel}
            onToggleExpanded={props.onTogglePanelExpanded}
            project={props.project}
          />
        </RightPanelViewSlot>
      ) : null}
      {visitedPersistentViews.has("stash") ? (
        <RightPanelViewSlot active={rightPanelView === "stash"}>
          <StashPanel
            active={props.active && props.open && rightPanelView === "stash"}
            expanded={props.panelExpanded}
            onClosePanel={props.onClosePanel}
            onToggleExpanded={props.onTogglePanelExpanded}
            project={props.project}
          />
        </RightPanelViewSlot>
      ) : null}
      {visitedPersistentViews.has("terminal") ? (
        <RightPanelViewSlot active={rightPanelView === "terminal"}>
          <ProjectTerminalTabsPanel
            active={props.active && props.open && rightPanelView === "terminal"}
            embedded={true}
            expanded={props.panelExpanded}
            onClosePanel={props.onClosePanel}
            onToggleExpanded={props.onTogglePanelExpanded}
            projectId={props.project.id}
          />
        </RightPanelViewSlot>
      ) : null}
    </Suspense>
  );
};
