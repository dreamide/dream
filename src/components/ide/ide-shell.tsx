import { useTranslations } from "next-intl";
import {
  lazy,
  Suspense,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { toast } from "sonner";
import { useShallow } from "zustand/react/shallow";
import { AppLoadingScreen } from "@/components/dream-loading-screen";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Toaster } from "@/components/ui/sonner";
import { dismissBootScreen } from "@/lib/boot-screen";
import { getDesktopApi, hasDesktopApi, reloadApp } from "@/lib/electron";
import { terminalClient } from "@/lib/terminal-client";
import { useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";
import { startActivityNotifications } from "./activity-notifications";
import { AppScreenshotToast } from "./app-screenshot-toast";
import { BotsSidebar } from "./bots/bots-sidebar";
import { ChatRuntimeHost } from "./chat/chat-runtime-host";
import { ChatSearchDialog } from "./chat-search-dialog";
import { chatTurnOutcomes } from "./chat-turn-outcome";
import { ChatsSidebar } from "./chats/chats-sidebar";
import { useHostPicker } from "./connection/host-picker-context";
import { DraftGuard } from "./draft-guard";
import { EmptyNamedWorkspace } from "./empty-named-workspace";
import { EmptyProjectWorkspace } from "./empty-project-workspace";
import { IdeHeader } from "./ide-header";
import {
  fileEditorSessions,
  flushWorkspaceForClose,
  hostReach,
  terminalSessionOwner,
  useIdeStore,
} from "./ide-store";
import { CollectionLibrary } from "./imagine/collection-library";
import {
  resolveMountedProjects,
  updateRecentStandaloneChatIds,
} from "./mounted-projects";
import { OpenProjectDialog } from "./open-project/open-project-dialog";
import {
  type EmptyView,
  isNamedProject,
  isStandaloneChatProject,
  shellViewOf,
  shownStandaloneChatProject,
  viewOf,
} from "./project-kind";
import { flushProjectPanelRefresh } from "./project-panel-refresh";
import { ProjectWorkspace } from "./project-workspace";
import { watchRendererUnload } from "./renderer-unload-guard";
import { GlobalShortcuts } from "./shortcuts/global-shortcuts";
import { onHostSettingsSaveError } from "./store/host-settings-sync";
import { useTrayLabels } from "./tray-labels";
import { useBrowserAgentCommands } from "./use-browser-agent-commands";
import { watchWindowReturn } from "./window-return";
import {
  SIDEBAR_WIDTH_PX,
  WORKSPACE_SIDE_NAV_WIDTH_PX,
} from "./workspace/constants";
import { UsageDialog } from "./workspace/usage-button";
import { WorkspaceActions } from "./workspace/workspace-actions";
import { afterPaint, waitForWorkspaceReady } from "./workspace-readiness";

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
  const homeCatalog = useIdeStore((s) => s.homeCatalog);
  const stateHydrated = useIdeStore((s) => s.stateHydrated);
  const hostsReady = useHostPicker()?.hostsReady ?? true;
  // The desktop stays up in the tray while remote access is enabled.
  useTrayLabels();
  const projects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const emptyView = useIdeStore((s) => s.appView);
  const currentView = activeProjectId
    ? shellViewOf(projects.find((project) => project.id === activeProjectId))
    : emptyView;
  // An empty selection in Imagine shows the collection library.
  const fallback = currentView === "imagine" ? "imagine" : "code";
  useLayoutEffect(() => {
    if (activeProjectId && emptyView !== fallback)
      useIdeStore.setState({ appView: fallback });
  }, [activeProjectId, emptyView, fallback]);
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
  const chatsProject = shownStandaloneChatProject(projects, activeProjectId);
  const renderedProject =
    mountedProjects.find((project) => project.id === renderedActiveProjectId) ??
    null;
  const bot =
    viewOf(renderedProject).sidebar === "bots" ? renderedProject : null;
  const [chatsCollapsed, setChatsCollapsed] = useState(false);
  const chatsWidth = chatsCollapsed
    ? WORKSPACE_SIDE_NAV_WIDTH_PX
    : SIDEBAR_WIDTH_PX;
  const chatsViewShown =
    chatsProject !== null &&
    (renderedProject !== null
      ? isStandaloneChatProject(renderedProject)
      : chatsProject.id === activeProjectId);
  const settingsOpen = useIdeStore((s) => s.settingsOpen);
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);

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
  const settingsT = useTranslations("settings");
  useEffect(
    () =>
      onHostSettingsSaveError((error) =>
        toast.error(settingsT("hostSaveFailed"), {
          description: error instanceof Error ? error.message : undefined,
          id: "host-settings-save",
        }),
      ),
    [settingsT],
  );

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

  useEffect(() => {
    if (!stateHydrated || !hostsReady || appReady) return;
    let cancelled = false;
    void waitForWorkspaceReady().then(() => {
      if (!cancelled) setAppReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, [appReady, hostsReady, setAppReady, stateHydrated]);

  useEffect(() => {
    if (homeCatalog.loaded) void refreshProviderModels();
  }, [homeCatalog, refreshProviderModels]);

  useEffect(() => {
    if (!appReady) return;
    let cancelled = false;
    dismissBootScreen();
    void afterPaint().then(() => {
      if (cancelled) return;
      void getDesktopApi()
        ?.restartWithHost({ kind: "ready" })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
    };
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

  // Follow catalog changes and lend this window's browser to Local agents.
  useEffect(() => hostReach.follow(useIdeStore), []);

  // Desktop event listeners
  // Terminal events from the Host socket and webview errors from Electron.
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
  // decides whether its Files are offered. So are a collection's, which its
  // gallery shows, and a bot's, which its chats show.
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
          if (isStandaloneChatProject(project) || isNamedProject(project)) {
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
      <GlobalShortcuts currentView={currentView} />
      <IdeHeader
        bot={bot}
        currentView={currentView}
        onEmptyViewChange={(appView: EmptyView) =>
          useIdeStore.setState({ appView })
        }
        sidebarWidthPx={
          bot ? SIDEBAR_WIDTH_PX : chatsViewShown ? chatsWidth : null
        }
      />

      <div className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
        {!stateHydrated ? null : (
          <>
            {bot ? (
              <div
                className="absolute inset-y-0 left-0 z-20 bg-surface-50 dark:bg-surface-900"
                style={{ width: SIDEBAR_WIDTH_PX }}
              >
                <BotsSidebar project={bot} />
              </div>
            ) : null}
            {chatsProject ? (
              // Match the workspace surface so mounted inactive Code views stay
              // covered behind the sidebar.
              <div
                aria-hidden={!chatsViewShown}
                className={cn(
                  "absolute inset-y-0 left-0 z-20 bg-surface-50 motion-safe:transition-[width] motion-safe:duration-200 motion-safe:ease-in-out dark:bg-surface-900",
                  !chatsViewShown && "hidden",
                )}
                inert={!chatsViewShown}
                style={{ width: chatsWidth }}
              >
                <ChatsSidebar
                  collapsed={chatsCollapsed}
                  onCollapsedChange={setChatsCollapsed}
                  project={chatsProject}
                  shown={chatsViewShown}
                />
              </div>
            ) : null}
            {mountedProjects.map((project) => {
              // Keep the outgoing surface painted while React prepares the
              // incoming workspace, then reveal and activate it atomically.
              // Project workspaces stay mounted so switching back is instant,
              // but only the visible surface owns shortcuts and native
              // webviews. (Chats run in the chat runtime, not in these
              // panels.)
              const active = project.id === renderedActiveProjectId;

              return (
                <div
                  aria-hidden={!active}
                  className={cn(
                    "absolute inset-y-0 right-0 min-h-0 bg-surface-50 dark:bg-surface-900",
                    isStandaloneChatProject(project) &&
                      "motion-safe:transition-[left] motion-safe:duration-200 motion-safe:ease-in-out",
                    active
                      ? "z-10 pointer-events-auto"
                      : // Keep inactive workspaces painted beneath the active
                        // one. Hiding or moving them offscreen makes Chromium
                        // rebuild the layer when a project is selected, which
                        // produces a blank frame during the tab switch.
                        "z-0 pointer-events-none",
                  )}
                  inert={!active}
                  key={project.id}
                  // A standalone chat leaves room for the Chats sidebar.
                  style={{
                    left: isStandaloneChatProject(project)
                      ? chatsWidth
                      : viewOf(project).sidebar
                        ? SIDEBAR_WIDTH_PX
                        : 0,
                  }}
                >
                  <ProjectWorkspace active={active} project={project} />
                </div>
              );
            })}
            {!renderedActiveProjectId ? (
              <div className="absolute inset-0 z-20 bg-surface-50 p-3 dark:bg-surface-900">
                {emptyView === "code" ? (
                  <EmptyProjectWorkspace />
                ) : emptyView === "imagine" ? (
                  <CollectionLibrary />
                ) : (
                  <EmptyNamedWorkspace key={emptyView} view={emptyView} />
                )}
                <WorkspaceActions className="absolute bottom-2 left-2" />
              </div>
            ) : null}
          </>
        )}
      </div>

      <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
        {stateHydrated && settingsOpen ? (
          <Suspense fallback={null}>
            <SettingsWorkspace />
          </Suspense>
        ) : null}
      </Dialog>

      <PersistenceBlockedBanner />

      <AppScreenshotToast />
      {stateHydrated ? <ChatSearchDialog /> : null}
      {stateHydrated ? <OpenProjectDialog /> : null}
      {stateHydrated ? <UsageDialog /> : null}
      <DraftGuard
        flushWorkspace={flushWorkspaceForClose}
        sessions={fileEditorSessions}
        projects={projects}
      />
      <Toaster />
    </div>
  );
};
