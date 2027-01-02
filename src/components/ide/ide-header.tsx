import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { BotIcon } from "./bots/bot-icon";
import { HistoryNavButtons } from "./header/history-nav-buttons";
import { HostSwitcher } from "./header/host-switcher";
import { HostUpdateButton } from "./header/host-update-button";
import { ProjectTabs } from "./header/project-tabs";
import { HeaderUpdateButton } from "./header/update-button";
import { ViewSwitcher, type ViewSwitcherProps } from "./header/view-switcher";
import { WindowControls } from "./header/window-controls";
import { useIdeStore } from "./ide-store";
import { CollectionTabs } from "./imagine/collection-tabs";
import {
  SIDEBAR_COLUMN_CLASS_NAME,
  SIDEBAR_WIDTH_PX,
} from "./workspace/constants";

export const IdeHeader = ({
  bot,
  currentView,
  onEmptyViewChange,
  sidebarWidthPx,
}: ViewSwitcherProps & {
  bot: ProjectConfig | null;
  /**
   * The width of the active sidebar on screen, if it is: the header continues
   * its column behind the arrows and view switcher.
   */
  sidebarWidthPx: number | null;
}) => {
  const appReady = useIdeStore((s) => s.appReady);
  const isMacOs = useIdeStore((s) => s.isMacOs);
  const isElectron = useIdeStore((s) => s.isElectron);
  const showWindowControls = !isMacOs && isElectron && appReady;

  return (
    <header
      id="app-titlebar"
      className="relative flex shrink-0 flex-col text-foreground [-webkit-app-region:drag]"
    >
      {sidebarWidthPx !== null ? (
        <div
          aria-hidden
          className={cn(
            SIDEBAR_COLUMN_CLASS_NAME,
            "absolute inset-y-0 left-0 motion-safe:transition-[width,opacity] motion-safe:duration-200 motion-safe:ease-in-out",
            sidebarWidthPx < SIDEBAR_WIDTH_PX && "opacity-0",
          )}
          style={{ width: sidebarWidthPx }}
        />
      ) : null}
      <div
        className={cn(
          "relative flex h-12 items-center gap-2 [-webkit-app-region:drag]",
          !showWindowControls && "pr-3",
        )}
      >
        <div
          className="flex shrink-0 items-center gap-2 [-webkit-app-region:drag] motion-safe:transition-[min-width] motion-safe:duration-200 motion-safe:ease-in-out"
          style={
            sidebarWidthPx !== null ? { minWidth: sidebarWidthPx } : undefined
          }
        >
          <div
            className={cn(
              "h-8 shrink-0 [-webkit-app-region:drag]",
              isMacOs ? "w-24" : "w-0",
            )}
          />

          {/* Back and forward through projects and chats. */}
          <HistoryNavButtons />

          <ViewSwitcher
            currentView={currentView}
            onEmptyViewChange={onEmptyViewChange}
          />
        </div>

        {bot && currentView === "bots" && (
          <div
            className="flex min-w-0 items-center gap-2 text-sm font-medium"
            title={bot.name}
          >
            <BotIcon bot={bot} />
            <span className="truncate">{bot.name}</span>
          </div>
        )}
        <div className="min-w-0 flex-1 [-webkit-app-region:drag]">
          <ProjectTabs hidden={currentView !== "code"} />
          {appReady && currentView === "imagine" && <CollectionTabs />}
        </div>

        <HostSwitcher />
        <HostUpdateButton />
        <HeaderUpdateButton />

        {showWindowControls ? <WindowControls /> : null}
      </div>
    </header>
  );
};
