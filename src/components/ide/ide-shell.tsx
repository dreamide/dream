import { useTranslations } from "next-intl";
import {
  lazy,
  Suspense,
  useDeferredValue,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useShallow } from "zustand/react/shallow";
import { AppLoadingScreen } from "@/components/dream-loading-screen";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/sonner";
import { dismissBootScreen } from "@/lib/boot-screen";
import { getDesktopApi, hasDesktopApi, reloadApp } from "@/lib/electron";
import { terminalClient } from "@/lib/terminal-client";
import { useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import { ConnectionBanner } from "../remote/connection-banner";
import { startActivityNotifications } from "./activity-notifications";
import { AppScreenshotToast } from "./app-screenshot-toast";
import { BotDialog } from "./bots/bot-dialog";
import { startBotInbox, useBotNotificationWords } from "./bots/bot-inbox";
import { BotsSidebar } from "./bots/bots-sidebar";
import { useTrayLabels } from "./bots/tray-labels";
import { ChatRuntimeHost } from "./chat/chat-runtime-host";
import { ChatSearchDialog } from "./chat-search-dialog";
import { chatTurnOutcomes } from "./chat-turn-outcome";
import { ChatsSidebar } from "./chats/chats-sidebar";
import { EmptyProjectWorkspace } from "./empty-project-workspace";
import { IdeHeader } from "./ide-header";
import { hostReach, terminalSessionOwner, useIdeStore } from "./ide-store";
import {
  resolveMountedProjects,
  updateRecentStandaloneChatIds,
} from "./mounted-projects";
import { OpenProjectDialog } from "./open-project/open-project-dialog";
import {
  isBotProject,
  isStandaloneChatProject,
  shownBotProject,
  shownStandaloneChatProject,
} from "./project-kind";
import { flushProjectPanelRefresh } from "./project-panel-refresh";
import { ProjectWorkspace } from "./project-workspace";
import { watchRendererUnload } from "./renderer-unload-guard";
import { GlobalShortcuts } from "./shortcuts/global-shortcuts";
import { SshPromptDialog } from "./ssh/ssh-prompt-dialog";
import { useBrowserAgentCommands } from "./use-browser-agent-commands";
import { watchWindowReturn } from "./window-return";
import { SIDEBAR_WIDTH_PX } from "./workspace/constants";

const SettingsWorkspace = lazy(() =>
  import("./settings-workspace").then((module) => ({
    default: module.SettingsWorkspace,
  })),
);

const CLI_UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;

/**
 * The workspace did not load: say so, and that nothing is being saved, so
 * the user restarts rather than rebuilding settings that are still on disk.
 */
const PersistenceBlockedBanner = () => {
  const t = useTranslations("app");
  const blocked = useIdeStore((state) => state.persistenceBlocked);
  if (!blocked) return null;
  return (
    <div
      className="fixed inset-x-0 top-12 z-50 mx-auto flex w-fit max-w-[90vw] items-center gap-3 rounded-md border border-destructive-border bg-destructive-surface px-4 py-2 text-destructive text-sm shadow-md"
      role="alert"
    >
      <span>{t("workspaceLoadFailed")}</span>
      <Button onClick={reloadApp} size="sm" variant="outline">
        {t("reload")}
      </Button>
    </div>
  );
};

export const IdeShell = () => {
  // ── Store selectors ─────────────────────────────────────────────────
  const appReady = useIdeStore((s) => s.appReady);
  const setAppReady = useIdeStore((s) => s.setAppReady);
  const stateHydrated = useIdeStore((s) => s.stateHydrated);
  // The desktop stays up in the tray while a home host schedule will run.
  useTrayLabels();
  const projects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const activeHostId = useIdeStore((s) => s.activeHostId);
  const deferredActiveProjectId = useDeferredValue(activeProjectId);
  const agentBrowserProjectIds = useIdeStore(
    useShallow((s) =>
      Object.entries(s.agentBrowserTabIdsByProject)
        .filter(([, ids]) => ids.length > 0)
        .map(([id]) => id),
    ),
  );
  // Mount each Project lazily on first activation (or when an agent drives its
  // browser), then keep it mounted at z-0 so subsequent tab switches stay instant.
  const [visitedProjectIds, setVisitedProjectIds] = useState<string[]>(() =>
    activeProjectId ? [activeProjectId] : [],
  );
  // Keep a small MRU of closed standalone chats mounted at z-0 so switching
  // back between recent chats is instant and deferred transitions can hold the
  // outgoing chat painted while a cold chat prepares.
  const [recentStandaloneChatIds, setRecentStandaloneChatIds] = useState<
    string[]
  >(() => (activeProjectId ? [activeProjectId] : []));
  const { mountedProjects, renderedActiveProjectId } = useMemo(
    () =>
      resolveMountedProjects({
        activeProjectId,
        agentBrowserProjectIds,
        closedProjects,
        deferredActiveProjectId,
        projects,
        recentStandaloneChatIds,
        visitedProjectIds,
      }),
    [
      activeProjectId,
      agentBrowserProjectIds,
      closedProjects,
      deferredActiveProjectId,
      projects,
      recentStandaloneChatIds,
      visitedProjectIds,
    ],
  );
  useEffect(() => {
    const openIds = new Set(projects.map((project) => project.id));
    setVisitedProjectIds((current) => {
      const next = current.filter((id) => openIds.has(id));
      let changed = next.length !== current.length;
      if (
        renderedActiveProjectId &&
        openIds.has(renderedActiveProjectId) &&
        !next.includes(renderedActiveProjectId)
      ) {
        next.push(renderedActiveProjectId);
        changed = true;
      }
      for (const id of agentBrowserProjectIds) {
        if (openIds.has(id) && !next.includes(id)) {
          next.push(id);
          changed = true;
        }
      }
      return changed ? next : current;
    });
  }, [agentBrowserProjectIds, projects, renderedActiveProjectId]);
  useEffect(() => {
    const liveChatProjectIds = new Set<string>();
    for (const chat of useIdeStore.getState().chats) {
      if (chat.deletedAt === null) liveChatProjectIds.add(chat.projectId);
    }
    setRecentStandaloneChatIds((current) =>
      updateRecentStandaloneChatIds(current, {
        activeProjectId: renderedActiveProjectId,
        closedProjects,
        liveChatProjectIds,
        projects,
      }),
    );
  }, [closedProjects, projects, renderedActiveProjectId]);
  // The Chats view: a standalone chat on screen gets the Chats sidebar
  // beside it. The sidebar stays mounted, hidden, while a Project is on
  // screen, so its search and scroll survive a trip to another tab.
  // Drive selection from `activeProjectId` so clicks highlight immediately on
  // frame 1, while keeping visibility aligned with the rendered surface so
  // switching views never flashes an empty gutter.
  const chatsProject = shownStandaloneChatProject(
    projects,
    activeProjectId,
    activeHostId,
  );
  const renderedProject =
    mountedProjects.find((project) => project.id === renderedActiveProjectId) ??
    null;
  const chatsViewShown =
    chatsProject !== null &&
    (renderedProject !== null
      ? isStandaloneChatProject(renderedProject)
      : chatsProject.id === activeProjectId);
  // The Bots view, the same way: the shown Bot beside the Bots sidebar.
  const botsProject = shownBotProject(
    projects,
    renderedActiveProjectId,
    activeHostId,
  );
  const botsViewShown =
    botsProject !== null && botsProject.id === renderedActiveProjectId;
  const settingsOpen = useIdeStore((s) => s.settingsOpen);
  const settingsSection = useIdeStore((s) => s.settingsSection);

  const hydrate = useIdeStore((s) => s.hydrate);
  const setIsMacOs = useIdeStore((s) => s.setIsMacOs);
  const setIsElectron = useIdeStore((s) => s.setIsElectron);
  const refreshProviderModels = useIdeStore((s) => s.refreshProviderModels);
  const checkCliUpdates = useIdeStore((s) => s.checkCliUpdates);

  // ── Effects ─────────────────────────────────────────────────────────

  // Agent browser tools (main process) ask the renderer to open/show tabs.
  useBrowserAgentCommands();

  // What each chat's turns come to, counting turns on the host this window
  // does not follow.
  useEffect(() => chatTurnOutcomes.watch(useIdeStore), []);

  // Desktop notifications for chats that finish, fail or wait in the
  // background.
  const workspaceT = useTranslations("workspace");
  useEffect(
    () =>
      startActivityNotifications((kind, values) =>
        workspaceT(
          kind === "finished"
            ? "notificationFinished"
            : kind === "failed"
              ? "notificationFailed"
              : "notificationWaiting",
          values,
        ),
      ),
    [workspaceT],
  );

  // Each Bot's unread count, and showing what its Bots told the user.
  const botsT = useTranslations("bots");
  const botNotificationWords = useBotNotificationWords();
  useEffect(
    () =>
      startBotInbox({
        ...botNotificationWords,
        bots: botsT("bots"),
        more: ({ count }) => botsT("notificationMore", { count }),
        open: botsT("openChat"),
      }),
    [botNotificationWords, botsT],
  );

  // Detect macOS and Electron
  useEffect(() => {
    setIsMacOs(/mac/i.test(window.navigator.userAgent));
    setIsElectron(hasDesktopApi());
  }, [setIsMacOs, setIsElectron]);

  // Hydrate state from storage
  useEffect(() => {
    void hydrate();
    useUiStore.getState().hydrateUi();
  }, [hydrate]);

  // Dev-only: log main-thread stalls (>=100ms) so interaction delays (e.g.
  // slow tab switches) can be attributed instead of guessed at.
  useEffect(() => {
    if (process.env.NODE_ENV !== "development") return;
    if (typeof PerformanceObserver === "undefined") return;

    let observer: PerformanceObserver | null = null;
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          if (entry.duration >= 100) {
            console.warn(
              `[perf] main thread blocked for ${Math.round(entry.duration)}ms`,
            );
          }
        }
      });
      observer.observe({ entryTypes: ["longtask"] });
    } catch {
      // longtask entries unsupported — nothing to observe.
    }

    return () => observer?.disconnect();
  }, []);

  // Mark app ready once hydration completes, and auto-refresh models
  useEffect(() => {
    if (!stateHydrated) return;
    void refreshProviderModels();
    setAppReady(true);
  }, [stateHydrated, setAppReady, refreshProviderModels]);

  useEffect(() => {
    if (!appReady) return;
    dismissBootScreen();
  }, [appReady]);

  // Desktop-owned terminals stop on unload; a detached host's outlive the page.
  useEffect(() => {
    const desktop = getDesktopApi();
    if (!desktop || desktop.hostMode === "detached") return;
    return watchRendererUnload({
      getState: useIdeStore.getState,
      stopAll: () => terminalClient.stopAll({ keepalive: true }),
    });
  }, []);

  // Each host's catalog changes made elsewhere (another window, the host
  // itself), this window's browser lent to hosts' agents, and what main
  // says about hosts' connections (store/host-reach.ts).
  useEffect(() => hostReach.follow(useIdeStore), []);

  // Desktop event listeners
  // Terminal output and status, from every host's socket (a browser client
  // has terminals too); the webview browser's errors, on the desktop.
  useEffect(() => {
    const desktopApi = getDesktopApi();
    terminalSessionOwner.setRefreshProject(flushProjectPanelRefresh);

    const removeTerminalData = terminalClient.onData((event) =>
      terminalSessionOwner.receiveOutput(event),
    );
    const removeTerminalStatus = terminalClient.onStatus((event) =>
      terminalSessionOwner.receiveStatus(event),
    );

    const removeBrowserError = desktopApi?.onBrowserError((event) => {
      if (event.projectId && event.tabId) {
        useIdeStore
          .getState()
          .updateBrowserTabStatus(event.projectId, event.tabId, {
            error: `${event.code}${event.description ? `: ${event.description}` : ""}`,
          });
      }
    });

    return () => {
      removeTerminalData();
      removeTerminalStatus();
      removeBrowserError?.();
    };
  }, []);

  // Discover a detached host's terminals after the workspace knows their projects.
  useEffect(
    () => terminalSessionOwner.followDiscovery(useIdeStore.subscribe),
    [],
  );

  // Re-check for newer agent CLI releases while the app stays open. The first
  // check runs after the startup provider models refresh.
  useEffect(() => {
    if (!appReady) return;
    const interval = window.setInterval(
      () => void checkCliUpdates(),
      CLI_UPDATE_CHECK_INTERVAL_MS,
    );
    return () => window.clearInterval(interval);
  }, [appReady, checkCliUpdates]);

  // Auto-refresh models when settings panel opens
  useEffect(() => {
    if (!settingsOpen || settingsSection !== "providers") {
      return;
    }
    void refreshProviderModels();
  }, [refreshProviderModels, settingsOpen, settingsSection]);

  // Check for updates whenever the settings panel opens
  useEffect(() => {
    if (!settingsOpen) {
      return;
    }
    void getDesktopApi()?.checkForUpdates();
  }, [settingsOpen]);

  // Commits and branch switches made outside the app (another terminal or
  // editor) are noticed when the person comes back to this window: every
  // open project's git is out of date. Only the project in front is read
  // now; the others when they are shown (ProjectResourcesShown). A
  // standalone chat's files are read again too: whether its folder has any
  // decides whether its Files are offered.
  useEffect(
    () =>
      watchWindowReturn(() => {
        const {
          bumpProjectFilesRefreshKey,
          bumpProjectGitRefreshKey,
          projects,
        } = useIdeStore.getState();
        for (const project of projects) {
          bumpProjectGitRefreshKey(project.id);
          if (isStandaloneChatProject(project)) {
            bumpProjectFilesRefreshKey(project.id);
          }
        }
      }),
    [],
  );

  // ── Render ──────────────────────────────────────────────────────────
  return (
    <div className="relative flex h-screen flex-col overflow-hidden bg-surface-50 text-foreground dark:bg-surface-900">
      {!appReady && <AppLoadingScreen />}
      <ChatRuntimeHost />
      <GlobalShortcuts />
      <div className="contents" inert={settingsOpen}>
        <IdeHeader
          sidebarWidthPx={
            chatsViewShown || botsViewShown ? SIDEBAR_WIDTH_PX : null
          }
        />
      </div>

      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {!stateHydrated ? null : (
          <>
            {chatsProject ? (
              <div
                aria-hidden={!chatsViewShown}
                className={cn(
                  "absolute inset-y-0 left-0 z-20",
                  !chatsViewShown && "hidden",
                )}
                inert={!chatsViewShown || settingsOpen}
                style={{ width: SIDEBAR_WIDTH_PX }}
              >
                <ChatsSidebar
                  project={chatsProject}
                  shown={chatsViewShown && !settingsOpen}
                />
              </div>
            ) : null}
            {botsProject ? (
              <div
                aria-hidden={!botsViewShown}
                className={cn(
                  "absolute inset-y-0 left-0 z-20",
                  !botsViewShown && "hidden",
                )}
                inert={!botsViewShown || settingsOpen}
                style={{ width: SIDEBAR_WIDTH_PX }}
              >
                <BotsSidebar
                  project={botsProject}
                  shown={botsViewShown && !settingsOpen}
                />
              </div>
            ) : null}
            {mountedProjects.map((project) => {
              // Keep the outgoing surface painted while React prepares the
              // incoming workspace, then reveal and activate it atomically.
              const selected = project.id === renderedActiveProjectId;
              // Project workspaces stay mounted so switching back is instant,
              // but only the visible surface owns shortcuts and native
              // webviews. (Chats run in the chat runtime, not in these
              // panels.)
              const active = selected && !settingsOpen;

              return (
                <div
                  aria-hidden={!active}
                  className={cn(
                    "absolute inset-y-0 right-0 min-h-0 bg-surface-50 dark:bg-surface-900",
                    selected
                      ? "z-10 pointer-events-auto"
                      : // Keep inactive workspaces painted beneath the active
                        // one. Hiding or moving them offscreen makes Chromium
                        // rebuild the layer when a project is selected, which
                        // produces a blank frame during the tab switch.
                        "z-0 pointer-events-none",
                  )}
                  inert={!active}
                  key={project.id}
                  // A standalone chat leaves room for the Chats sidebar,
                  // a Bot for the Bots sidebar.
                  style={{
                    left:
                      isStandaloneChatProject(project) || isBotProject(project)
                        ? SIDEBAR_WIDTH_PX
                        : 0,
                  }}
                >
                  <ProjectWorkspace active={active} project={project} />
                </div>
              );
            })}
            {!renderedActiveProjectId ? (
              <div
                className="absolute inset-0 z-20 bg-surface-50 p-3 dark:bg-surface-900"
                inert={settingsOpen}
              >
                <EmptyProjectWorkspace />
              </div>
            ) : null}
          </>
        )}
      </div>

      {/* Settings is a full-window workspace layered above the titlebar and
          every other surface; everything beneath stays mounted but inert. */}
      {stateHydrated && settingsOpen ? (
        <div
          className="absolute inset-0 z-40 min-h-0 bg-surface-50 dark:bg-surface-900"
          data-app-view="settings"
        >
          <Suspense fallback={null}>
            <SettingsWorkspace />
          </Suspense>
        </div>
      ) : null}

      <PersistenceBlockedBanner />
      <ConnectionBanner />
      <AppScreenshotToast />
      {stateHydrated ? <ChatSearchDialog /> : null}
      {stateHydrated ? <OpenProjectDialog /> : null}
      {stateHydrated ? <BotDialog /> : null}
      <SshPromptDialog />
      <Toaster />
    </div>
  );
};
