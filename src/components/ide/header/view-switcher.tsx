import {
  Bot as BotIcon,
  Code2,
  type LucideIcon,
  MessageSquare,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type CSSProperties, useMemo } from "react";
import { StatusDot, type StatusDotColor } from "@/components/ui/status-dot";
import { cn } from "@/lib/utils";
import { useOpenBots } from "../bots/bots-view";
import { useIdeStore } from "../ide-store";
import {
  isBotProject,
  isOrdinaryProject,
  isProjectOnHost,
  isStandaloneChatProject,
  lastUsedOrdinaryProject,
  type ShellView,
  shellViewOf,
} from "../project-kind";
import { useOpenChatsView } from "../standalone-chats";
import { type ActivitySummary, summarizeActivity } from "./project-tab-status";
import { useProjectActivity } from "./use-project-activity";

const ACTIVITY_DOT: Record<
  Exclude<ActivitySummary, null>,
  {
    color: StatusDotColor;
    labelKey: "viewWaiting" | "viewFinished" | "viewWorking";
  }
> = {
  awaitingAnswer: { color: "amber", labelKey: "viewWaiting" },
  completed: { color: "green", labelKey: "viewFinished" },
  running: { color: "blue", labelKey: "viewWorking" },
};

interface ViewOption {
  activity: ActivitySummary;
  icon: LucideIcon;
  id: ShellView;
  label: string;
}

/**
 * Switches between the Chats, Bots and Code views. The view on screen
 * follows the active Project, so switching shows a Project of that view's
 * kind: where the user left off in it, never closing what another view has
 * open. Each view says when one of its chats needs the user, finished
 * unseen, or is still working, so nothing goes unnoticed in a view that is
 * not shown.
 */
export const ViewSwitcher = () => {
  const t = useTranslations("workspace");
  const projectsT = useTranslations("projects");
  const botsT = useTranslations("bots");
  const appReady = useIdeStore((s) => s.appReady);
  const projects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const activeHostId = useIdeStore((s) => s.activeHostId);
  const setActiveProjectId = useIdeStore((s) => s.setActiveProjectId);
  const openChatsView = useOpenChatsView();
  const openBots = useOpenBots();
  const activity = useProjectActivity();

  const currentView = shellViewOf(
    projects.find((project) => project.id === activeProjectId),
  );

  const options = useMemo<ViewOption[]>(() => {
    const hostProjects = projects.filter((p) =>
      isProjectOnHost(p, activeHostId),
    );
    const everyProject = [
      ...hostProjects,
      ...closedProjects.filter((p) => isProjectOnHost(p, activeHostId)),
    ];
    const idsOf = (list: typeof projects) => list.map((project) => project.id);
    return [
      {
        // A standalone chat can finish after its Project closed.
        activity: summarizeActivity(
          activity,
          idsOf(everyProject.filter(isStandaloneChatProject)),
          activeProjectId,
        ),
        icon: MessageSquare,
        id: "chats",
        label: projectsT("chats"),
      },
      {
        activity: summarizeActivity(
          activity,
          idsOf(everyProject.filter(isBotProject)),
          activeProjectId,
        ),
        icon: BotIcon,
        id: "bots",
        label: botsT("bots"),
      },
      {
        // Only the open ones: a closed Project's chats do not run.
        activity: summarizeActivity(
          activity,
          idsOf(hostProjects.filter(isOrdinaryProject)),
          activeProjectId,
        ),
        icon: Code2,
        id: "code",
        label: t("workspaceCode"),
      },
    ];
  }, [
    activeHostId,
    activeProjectId,
    activity,
    botsT,
    closedProjects,
    projects,
    projectsT,
    t,
  ]);

  const show = (view: ShellView) => {
    if (view === currentView) return;
    if (view === "chats") {
      void openChatsView();
      return;
    }
    if (view === "bots") {
      void openBots();
      return;
    }
    // Back to the Project used last on this machine, else the page that opens one.
    const state = useIdeStore.getState();
    setActiveProjectId(
      lastUsedOrdinaryProject(state.projects, state.activeHostId)?.id ?? null,
    );
  };

  if (!appReady) return null;

  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.id === currentView),
  );

  return (
    <nav
      aria-label={t("workspaces")}
      className="relative inline-grid shrink-0 auto-cols-fr grid-flow-col rounded-md bg-surface-200/70 p-0.5 [-webkit-app-region:no-drag] dark:bg-surface-800/60"
    >
      {/* Segments are equal width, so the thumb is one segment wide and
          moves by whole multiples of itself, as in SegmentedToggle. */}
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0.5 left-0.5 w-[calc((100%_-_0.25rem)_/_var(--segments))] translate-x-[calc(var(--selected)_*_100%)] rounded-sm bg-background shadow-sm transition-transform duration-200 ease-out motion-reduce:transition-none dark:bg-surface-700"
        style={
          {
            "--segments": options.length,
            "--selected": selectedIndex,
          } as CSSProperties
        }
      />
      {options.map((option, index) => {
        const selected = index === selectedIndex;
        const Icon = option.icon;
        const dot = option.activity ? ACTIVITY_DOT[option.activity] : null;
        const title = dot
          ? `${option.label} · ${t(dot.labelKey)}`
          : option.label;
        return (
          <button
            aria-current={selected ? "page" : undefined}
            aria-label={title}
            className={cn(
              "relative z-10 flex size-7 items-center justify-center rounded-sm outline-none transition-colors duration-200 focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500",
              selected
                ? "text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
            key={option.id}
            onClick={() => show(option.id)}
            title={title}
            type="button"
          >
            <span className="relative flex">
              <Icon className="size-3.5" />
              {dot ? (
                <StatusDot
                  className="-right-1 -top-1 absolute size-1.5"
                  color={dot.color}
                />
              ) : null}
            </span>
          </button>
        );
      })}
    </nav>
  );
};
