// Each of a Bot's right-panel views (bot-panels.ts): activity
// (bot-activity.tsx), schedules (bot-schedules-panel.tsx) and memory
// (bot-memory-panel.tsx), framed with its matching right-rail icon and title.
import { Brain, Clock, List } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentType } from "react";
import type { BotPanelView } from "@/types/ide";
import { AppShellPlaceholder } from "../ide-helpers";
import { BotActivityTab } from "./bot-activity";
import { type HostBot, useBotOfProject } from "./bot-catalog";
import { BotMemoryTab } from "./bot-memory-panel";
import { BotPanelFrame, type BotPanelProps } from "./bot-panel-frame";
import { BotSchedulesTab } from "./bot-schedules-panel";

const VIEW_META: Record<
  BotPanelView,
  {
    icon: ComponentType<{ className?: string }>;
    titleKey: "activity" | "schedules" | "memory";
  }
> = {
  botActivity: { icon: List, titleKey: "activity" },
  botMemory: { icon: Brain, titleKey: "memory" },
  botSchedules: { icon: Clock, titleKey: "schedules" },
};

export const BotPanel = ({
  active,
  expanded,
  onClosePanel,
  onToggleExpanded,
  project,
  view,
}: BotPanelProps & { view: BotPanelView }) => {
  const t = useTranslations("bots");
  const bot = useBotOfProject(project.id);
  const { icon, titleKey } = VIEW_META[view];
  const title = t(titleKey);

  if (!bot) {
    return (
      <BotPanelFrame
        expanded={expanded}
        icon={icon}
        onClosePanel={onClosePanel}
        onToggleExpanded={onToggleExpanded}
        title={title}
      >
        <AppShellPlaceholder message={t("botGone")} />
      </BotPanelFrame>
    );
  }

  const isMemory = view === "botMemory";

  return (
    <BotPanelFrame
      expanded={expanded}
      icon={icon}
      onClosePanel={onClosePanel}
      onToggleExpanded={onToggleExpanded}
      scrollable={!isMemory}
      title={title}
    >
      {/* Another Bot starts over, with nothing typed in this one. */}
      <div
        className={
          isMemory
            ? "@container flex h-full min-h-0 flex-col overflow-hidden"
            : "@container flex min-h-full flex-col p-3"
        }
        key={`${bot.hostId}:${bot.id}`}
      >
        <BotPanelBody active={active} bot={bot} project={project} view={view} />
      </div>
    </BotPanelFrame>
  );
};

const BotPanelBody = ({
  active,
  bot,
  project,
  view,
}: {
  active: boolean;
  bot: HostBot;
  project: BotPanelProps["project"];
  view: BotPanelView;
}) => {
  if (view === "botActivity") {
    return <BotActivityTab active={active} bot={bot} />;
  }
  if (view === "botSchedules") {
    return <BotSchedulesTab active={active} bot={bot} />;
  }
  return <BotMemoryTab active={active} name={bot.name} project={project} />;
};
