import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { SIDEBAR_WIDTH_PX } from "../workspace/constants";
import { WorkspaceActions } from "../workspace/workspace-actions";
import { useBots } from "./bot-actions";
import { BotResults } from "./bot-results";
import { BotsSidebar } from "./bots-sidebar";
import { useBotsView } from "./bots-view";
import { CreateBot } from "./create-bot";
import { useSchedulesOf } from "./schedules-store";

/**
 * The Bots view around its chats: the bots, and their results or the page
 * that makes one. A chat covers the results, which stay as they were left.
 */
export function BotsHome({ project }: { project: ProjectConfig | null }) {
  const bots = useBots();
  const { botId, creating } = useBotsView();
  const bot = bots.find(({ id }) => id === botId) ?? null;
  useSchedulesOf(bots.map(({ id }) => id));
  const hasBots = bots.length > 0;

  return (
    <>
      {hasBots ? (
        <div
          className="absolute inset-y-0 left-0 z-20 bg-surface-50 dark:bg-surface-900"
          style={{ width: SIDEBAR_WIDTH_PX }}
        >
          <BotsSidebar bots={bots} project={project} />
        </div>
      ) : null}
      <div
        className={cn(
          "absolute inset-y-0 right-0 bg-surface-50 dark:bg-surface-900",
          project ? "invisible z-0" : "z-20",
        )}
        inert={project !== null}
        style={{ left: hasBots ? SIDEBAR_WIDTH_PX : 0 }}
      >
        {creating || !hasBots ? (
          <CreateBot />
        ) : (
          <BotResults
            bot={bot}
            bots={bots}
            key={bot?.id ?? "all"}
            shown={project === null}
          />
        )}
        {hasBots ? null : (
          <WorkspaceActions className="absolute bottom-2 left-2" />
        )}
      </div>
    </>
  );
}
