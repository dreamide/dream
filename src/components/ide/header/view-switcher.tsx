import { DESKTOP_VIEWS } from "@dream/desktop-shared/views.js";
import {
  Astroid,
  Bot,
  Code2,
  type LucideIcon,
  MessageSquare,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { SegmentIndicator } from "@/components/ui/segmented-toggle";
import { StatusDot, type StatusDotColor } from "@/components/ui/status-dot";
import { getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { openBotsView } from "../bots/bot-actions";
import { BotDialog } from "../bots/bot-dialog";
import { useIdeStore } from "../ide-store";
import {
  hostKeepsCollections,
  openImagineView,
} from "../imagine/collection-actions";
import { type ShellView, shellViewOf } from "../project-kind";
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
 * Switches between desktop views. The view on screen follows the
 * active Project, so switching shows a Project of that view's kind: where
 * the user left off in it, never closing what another view has open. Each
 * view says when one of its chats needs the user, finished unseen, or is
 * still working, so nothing goes unnoticed in a view that is not shown.
 */
export const ViewSwitcher = () => {
  const t = useTranslations("workspace");
  const commonT = useTranslations("common");
  const imagineT = useTranslations("imagine");
  const appReady = useIdeStore((s) => s.appReady);
  const projects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const showCodeView = useIdeStore((s) => s.showCodeView);
  const [creating, setCreating] = useState(false);
  const openChatsView = useOpenChatsView();
  const activity = useProjectActivity();

  const currentView = shellViewOf(
    projects.find((project) => project.id === activeProjectId),
  );

  const options = useMemo<ViewOption[]>(() => {
    const everyProject = [...projects, ...closedProjects];
    const entries = {
      chats: { icon: MessageSquare, label: commonT("chat") },
      bots: { icon: Bot, label: t("bots") },
      imagine: { icon: Astroid, label: imagineT("title") },
      code: { icon: Code2, label: t("workspaceCode") },
    };
    return DESKTOP_VIEWS.map(({ id, sidebar }) => ({
      id,
      ...entries[id],
      activity: summarizeActivity(
        activity,
        (sidebar ? everyProject : projects)
          .filter((p) => shellViewOf(p) === id)
          .map((p) => p.id),
        activeProjectId,
      ),
    }));
  }, [
    activeProjectId,
    activity,
    closedProjects,
    commonT,
    imagineT,
    projects,
    t,
  ]);

  const show = (view: ShellView) => {
    if (view === currentView) {
      useIdeStore.getState().cancelChatVisit();
      return;
    }
    const activate = {
      chats: openChatsView,
      bots: () => {
        if (!openBotsView()) setCreating(true);
      },
      imagine: () =>
        openImagineView(imagineT("firstCollection")).catch((error) => {
          toast.error(
            hostKeepsCollections()
              ? imagineT("failed")
              : imagineT("hostOutdated"),
            { description: getApiErrorMessage(error, "") || undefined },
          );
        }),
      code: showCodeView,
    };
    void activate[view]();
  };

  if (!appReady) return null;

  const selectedIndex = Math.max(
    0,
    options.findIndex((option) => option.id === currentView),
  );

  return (
    <>
      {creating && <BotDialog onClose={() => setCreating(false)} />}
      <nav
        aria-label={t("workspaces")}
        className="relative inline-grid shrink-0 auto-cols-fr grid-flow-col rounded-md bg-surface-200/70 p-0.5 [-webkit-app-region:no-drag] dark:bg-surface-800/60"
      >
        <SegmentIndicator
          count={options.length}
          selectedIndex={selectedIndex}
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
    </>
  );
};
