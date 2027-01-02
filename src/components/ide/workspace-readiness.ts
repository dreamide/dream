import { normalizeLocalePreference } from "@/i18n/config";
import { connectionSupervisor } from "@/lib/connections/runtime";
import type { ConnectionSupervisor } from "@/lib/connections/supervisor";
import { loadProjectSchedules } from "./bots/schedules-store";
import { useIdeStore } from "./ide-store";
import { isBotProject } from "./project-kind";
import {
  type ProjectResourceKind,
  projectResources,
} from "./project-resources";
import {
  refreshHomeHostSettings,
  waitForHomeHostSettings,
} from "./store/host-settings-sync";
import type { IdeState } from "./store/ide-store-types";

/**
 * Total time a cold load or Host resume waits for workspace data before
 * revealing anyway, so one slow endpoint never stalls the window.
 */
export const WORKSPACE_READY_TIMEOUT_MS = 5_000;

/** External GitHub CLI reads can take several seconds; do not block reveal on them. */
const DEFERRED_RESOURCE_KINDS: readonly ProjectResourceKind[] = [
  "pullRequestContext",
  "pullRequestRead",
];

type ReadyStore = {
  getState: () => Pick<
    IdeState,
    | "activeProjectId"
    | "appView"
    | "chats"
    | "closedProjects"
    | "homeCatalog"
    | "loadRecentMessagesForChat"
    | "messagesByChatId"
    | "projects"
    | "refreshProviderModels"
  >;
  subscribe: (
    listener: (state: Pick<IdeState, "homeCatalog">) => void,
  ) => () => void;
};

export interface WorkspaceReadinessDeps {
  store?: ReadyStore;
  supervisor?: Pick<ConnectionSupervisor, "get" | "subscribe">;
  waitForResources?: (options: {
    excludeKinds?: readonly ProjectResourceKind[];
  }) => Promise<void>;
  waitForHostSettings?: () => Promise<void>;
  refreshHostSettings?: () => Promise<void>;
  loadSchedules?: (projectId: string) => Promise<void>;
  yieldForEffects?: () => Promise<void>;
  now?: () => number;
}

/**
 * Waits two animation frames so React commits and Chromium paints the view
 * before it is revealed. A short timeout prevents hanging when the window is
 * minimized or background-throttled.
 */
export const afterPaint = (timeoutMs = 100): Promise<void> =>
  new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function") {
      setTimeout(resolve, 0);
      return;
    }
    let done = false;
    let firstFrame = 0;
    let secondFrame = 0;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (firstFrame) cancelAnimationFrame(firstFrame);
      if (secondFrame) cancelAnimationFrame(secondFrame);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    firstFrame = requestAnimationFrame(() => {
      firstFrame = 0;
      secondFrame = requestAnimationFrame(() => {
        secondFrame = 0;
        finish();
      });
    });
  });

/**
 * Waits for `App` to apply a changed locale preference to `documentElement.lang`
 * on a resumed view so translated strings do not swap after reveal.
 */
export const waitForLocaleApplied = (
  localePreference: string | undefined,
  timeoutMs = 1_000,
): Promise<void> => {
  if (!localePreference || typeof document === "undefined") {
    return Promise.resolve();
  }
  const expected = normalizeLocalePreference(localePreference);
  if (document.documentElement.lang === expected) {
    return Promise.resolve();
  }
  if (typeof MutationObserver !== "function") {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      observer.disconnect();
      resolve();
    };
    const observer = new MutationObserver(() => {
      if (document.documentElement.lang === expected) finish();
    });
    const timer = setTimeout(finish, timeoutMs);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["lang"],
    });
  });
};

const raceTimeout = async <T>(
  promise: Promise<T>,
  remainingMs: number,
): Promise<void> => {
  if (remainingMs <= 0) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      promise.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, remainingMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
};

const waitForCatalogSettlement = (
  store: ReadyStore,
  supervisor: Pick<ConnectionSupervisor, "get" | "subscribe">,
  remainingMs: number,
): Promise<void> => {
  const isSettled = () => {
    const { homeCatalog } = store.getState();
    if (homeCatalog.loaded || homeCatalog.error !== null) return true;
    const { status } = supervisor.get();
    return status !== "connecting" && status !== "reconnecting";
  };
  if (isSettled() || remainingMs <= 0) return Promise.resolve();

  return new Promise((resolve) => {
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      stopStore();
      stopSupervisor();
      resolve();
    };
    const check = () => {
      if (isSettled()) finish();
    };
    const stopStore = store.subscribe(check);
    const stopSupervisor = supervisor.subscribe(check);
    const timer = setTimeout(finish, remainingMs);
    check();
  });
};

/**
 * Waits until the visible workspace's initial data (Host catalog, active chat
 * transcripts, provider models, Host settings, the bots' schedules, and active
 * project git/file resources) has settled so the view can be revealed atomically.
 */
export const waitForWorkspaceReady = async (
  {
    refreshHostSettings = false,
    timeoutMs = WORKSPACE_READY_TIMEOUT_MS,
  }: { refreshHostSettings?: boolean; timeoutMs?: number } = {},
  {
    store = useIdeStore,
    supervisor = connectionSupervisor,
    waitForResources = (options) => projectResources.waitForActive(options),
    waitForHostSettings = waitForHomeHostSettings,
    refreshHostSettings: pullHostSettings = refreshHomeHostSettings,
    loadSchedules = loadProjectSchedules,
    yieldForEffects = () => afterPaint(50),
    now = Date.now,
  }: WorkspaceReadinessDeps = {},
): Promise<void> => {
  const deadline = now() + timeoutMs;
  const remaining = () => Math.max(0, deadline - now());

  await waitForCatalogSettlement(store, supervisor, remaining());

  const state = store.getState();
  if (!state.homeCatalog.loaded || remaining() <= 0) return;

  const activeProject =
    state.projects.find((project) => project.id === state.activeProjectId) ??
    null;

  const visibleChatIds = activeProject
    ? [
        ...new Set([
          ...activeProject.ui.openChatIds,
          ...(activeProject.ui.activeChatId
            ? [activeProject.ui.activeChatId]
            : []),
        ]),
      ].filter((chatId) =>
        state.chats.some(
          (chat) =>
            chat.id === chatId &&
            chat.projectId === activeProject.id &&
            chat.deletedAt === null,
        ),
      )
    : [];

  const tasks: Promise<unknown>[] = [
    state.refreshProviderModels(),
    refreshHostSettings ? pullHostSettings() : waitForHostSettings(),
  ];

  for (const chatId of visibleChatIds) {
    if (!Object.hasOwn(state.messagesByChatId, chatId)) {
      tasks.push(state.loadRecentMessagesForChat(chatId));
    }
  }

  // The Bots view lists every bot with its next time.
  if (activeProject ? isBotProject(activeProject) : state.appView === "bots") {
    for (const project of [...state.projects, ...state.closedProjects]) {
      if (isBotProject(project)) tasks.push(loadSchedules(project.id));
    }
  }

  // Let newly mounted or resumed workspace panels subscribe to project resources
  // before waiting for active reads to settle.
  tasks.push(
    yieldForEffects().then(() =>
      waitForResources({ excludeKinds: DEFERRED_RESOURCE_KINDS }),
    ),
  );

  await raceTimeout(Promise.allSettled(tasks), remaining());
};
