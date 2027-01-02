import { useChatSearchStore } from "../chat-search";
import { useIdeStore } from "../ide-store";
import { showOpenProjectDialog } from "../open-project/open-project-dialog-state";
import type { ShellView } from "../project-kind";
import { useStartStandaloneChat } from "../standalone-chats";
import { useShortcut, useShortcutDispatcher } from "./shortcuts";

/**
 * Installs the shortcut dispatcher and the shortcuts that belong to the whole
 * window rather than to one project. Renders nothing.
 */
export const GlobalShortcuts = ({
  currentView,
}: {
  currentView: ShellView;
}) => {
  useShortcutDispatcher();

  const setSettingsOpen = useIdeStore((state) => state.setSettingsOpen);
  const openChatSearch = useChatSearchStore((state) => state.setOpen);

  useShortcut("openSettings", () => setSettingsOpen(true));
  useShortcut("searchChats", () => openChatSearch(true));
  const tabView = currentView === "imagine" ? "imagine" : "code";
  useShortcut("openProject", () => {
    if (tabView === "imagine") useIdeStore.getState().setActiveProjectId(null);
    else showOpenProjectDialog();
  });
  const startStandaloneChat = useStartStandaloneChat();
  useShortcut("newStandaloneChat", () => void startStandaloneChat());
  useShortcut("nextProject", () =>
    useIdeStore.getState().cycleProject(1, tabView),
  );
  useShortcut("previousProject", () =>
    useIdeStore.getState().cycleProject(-1, tabView),
  );

  return null;
};
