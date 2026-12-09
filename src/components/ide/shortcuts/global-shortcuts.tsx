import { useChatSearchStore } from "../chat-search";
import { useIdeStore } from "../ide-store";
import { showOpenProjectDialog } from "../open-project/open-project-dialog-state";
import { useStartStandaloneChat } from "../standalone-chats";
import { useShortcut, useShortcutDispatcher } from "./shortcuts";

/**
 * Installs the shortcut dispatcher and the shortcuts that belong to the whole
 * window rather than to one project. Renders nothing.
 */
export const GlobalShortcuts = () => {
  useShortcutDispatcher();

  const settingsOpen = useIdeStore((state) => state.settingsOpen);
  const setSettingsOpen = useIdeStore((state) => state.setSettingsOpen);
  const openChatSearch = useChatSearchStore((state) => state.setOpen);

  useShortcut("openSettings", () => setSettingsOpen(true), !settingsOpen);
  useShortcut("searchChats", () => openChatSearch(true));
  useShortcut("openProject", showOpenProjectDialog);
  const startStandaloneChat = useStartStandaloneChat();
  useShortcut(
    "newStandaloneChat",
    () => void startStandaloneChat(useIdeStore.getState().activeHostId),
    !settingsOpen,
  );
  useShortcut(
    "nextProject",
    () => useIdeStore.getState().cycleProject(1),
    !settingsOpen,
  );
  useShortcut(
    "previousProject",
    () => useIdeStore.getState().cycleProject(-1),
    !settingsOpen,
  );

  return null;
};
