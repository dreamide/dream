import { BotsHome } from "@/components/ide/bots/bots-home";
import { useIdeStore } from "@/components/ide/ide-store";
import { ProjectWorkspace } from "@/components/ide/project-workspace";
import { SIDEBAR_WIDTH_PX } from "@/components/ide/workspace/constants";

/** The Bots view as the shell lays it out: a bot's chat covers the results. */
export function BotsView() {
  const project = useIdeStore(
    (s) => s.projects.find(({ id }) => id === s.activeProjectId) ?? null,
  );
  return (
    <div className="relative h-screen overflow-hidden bg-surface-50 text-foreground dark:bg-surface-900">
      <BotsHome project={project} />
      {project ? (
        <div
          className="absolute inset-y-0 right-0 z-10 bg-surface-50 dark:bg-surface-900"
          data-bot-chat
          style={{ left: SIDEBAR_WIDTH_PX }}
        >
          <ProjectWorkspace active project={project} />
        </div>
      ) : null}
    </div>
  );
}
