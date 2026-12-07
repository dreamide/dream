import { Search, Settings } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { BotHeader } from "./bots/bot-header";
import { useChatSearchStore } from "./chat-search";
import { HistoryNavButtons } from "./header/history-nav-buttons";
import { MachineSwitcher } from "./header/machine-switcher";
import { ProjectTabs } from "./header/project-tabs";
import { HeaderUpdateButton } from "./header/update-button";
import { ViewSwitcher } from "./header/view-switcher";
import { WindowControls } from "./header/window-controls";
import { useIdeStore } from "./ide-store";
import { isBotProject } from "./project-kind";
import { useShortcutTitle } from "./shortcuts/shortcut-keys";
import { SIDEBAR_COLUMN_CLASS_NAME } from "./workspace/constants";

export const IdeHeader = ({
  sidebarWidthPx,
}: {
  /**
   * The width of the Chats or Bots sidebar on screen, if one is: the header
   * continues its column behind the arrows and view switcher.
   */
  sidebarWidthPx: number | null;
}) => {
  const t = useTranslations("common");
  const workspaceT = useTranslations("workspace");
  const openChatSearch = useChatSearchStore((s) => s.setOpen);
  const appReady = useIdeStore((s) => s.appReady);
  const activeBotProject = useIdeStore((s) => {
    const project = s.projects.find((item) => item.id === s.activeProjectId);
    return project && isBotProject(project) ? project : null;
  });
  const isMacOs = useIdeStore((s) => s.isMacOs);
  const isElectron = useIdeStore((s) => s.isElectron);
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);
  const setSettingsSection = useIdeStore((s) => s.setSettingsSection);

  const searchChatsTitle = useShortcutTitle(
    "searchChats",
    workspaceT("searchChats"),
  );
  const settingsTitle = useShortcutTitle("openSettings", t("settings"));

  const openSettings = () => {
    setSettingsSection("appearance");
    setSettingsOpen(true);
  };

  return (
    <header
      id="app-titlebar"
      className="relative flex shrink-0 flex-col text-foreground [-webkit-app-region:drag]"
    >
      {sidebarWidthPx !== null ? (
        <div
          aria-hidden
          className={cn(SIDEBAR_COLUMN_CLASS_NAME, "absolute inset-y-0 left-0")}
          style={{ width: sidebarWidthPx }}
        />
      ) : null}
      <div className="relative flex h-12 items-center gap-2 [-webkit-app-region:drag]">
        <div
          className="flex shrink-0 items-center gap-2 [-webkit-app-region:drag]"
          style={
            sidebarWidthPx !== null ? { width: sidebarWidthPx } : undefined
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

          {/* Chats, Bots and Code. */}
          <ViewSwitcher />
        </div>

        {appReady && activeBotProject ? (
          <BotHeader project={activeBotProject} />
        ) : (
          <ProjectTabs />
        )}

        <HeaderUpdateButton />

        <MachineSwitcher />

        <Button
          aria-label={workspaceT("searchChats")}
          className="size-8 text-muted-foreground hover:text-foreground [-webkit-app-region:no-drag]"
          onClick={() => openChatSearch(true)}
          size="icon"
          title={searchChatsTitle}
          variant="ghost"
        >
          <Search className="size-4" />
        </Button>

        <Button
          aria-label={t("settings")}
          className="mr-2 size-8 text-muted-foreground hover:text-foreground [-webkit-app-region:no-drag]"
          onClick={openSettings}
          size="icon"
          title={settingsTitle}
          variant="ghost"
        >
          <Settings className="size-4" />
        </Button>

        {!isMacOs && isElectron && appReady ? <WindowControls /> : null}
      </div>
    </header>
  );
};
