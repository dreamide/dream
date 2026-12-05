// A Bot's profile, in its right panel (bot-panels.ts): who it is, with
// one tab each for what it did and told its user (bot-activity.tsx), when
// it works on its own (bot-schedules-panel.tsx), what it remembers
// (bot-memory-panel.tsx) and its settings (bot-settings.tsx). A tab mounts
// when first shown and keeps what was typed in it while another is shown;
// it reads only while it is on screen.
import { Bot } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useCallback, useState } from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";
import { BotActivityTab } from "./bot-activity";
import { type HostBot, useBotOfProject } from "./bot-catalog";
import { useBotUnread } from "./bot-inbox";
import { BotMemoryTab } from "./bot-memory-panel";
import { BotPanelFrame, type BotPanelProps } from "./bot-panel-frame";
import {
  BOT_PROFILE_TABS,
  type BotProfileTab,
  botProfileKey,
  useBotProfile,
  useBotProfileTab,
} from "./bot-panels";
import { BotSchedulesTab } from "./bot-schedules-panel";
import { BotSettingsTab } from "./bot-settings";

const isProfileTab = (value: unknown): value is BotProfileTab =>
  BOT_PROFILE_TABS.includes(value as BotProfileTab);

export const BotProfilePanel = ({
  active,
  expanded,
  onClosePanel,
  onToggleExpanded,
  project,
}: BotPanelProps) => {
  const t = useTranslations("bots");
  const bot = useBotOfProject(project.id);
  if (!bot) {
    return (
      <BotPanelFrame
        expanded={expanded}
        icon={Bot}
        onClosePanel={onClosePanel}
        onToggleExpanded={onToggleExpanded}
        title={t("profile")}
      >
        <p className="p-3 text-muted-foreground text-sm">{t("botGone")}</p>
      </BotPanelFrame>
    );
  }
  return (
    <BotProfile
      active={active}
      bot={bot}
      expanded={expanded}
      // Another Bot's profile starts over, with nothing typed in this one.
      key={botProfileKey(bot.hostId, bot.id)}
      onClosePanel={onClosePanel}
      onToggleExpanded={onToggleExpanded}
      project={project}
    />
  );
};

const BotProfile = ({
  active,
  bot,
  expanded,
  onClosePanel,
  onToggleExpanded,
  project,
}: BotPanelProps & { bot: HostBot }) => {
  const t = useTranslations("bots");
  const tab = useBotProfileTab(bot.hostId, bot.id);
  const setTab = useBotProfile((state) => state.setTab);
  const unread = useBotUnread(bot.hostId, bot.id);
  const shown = (of: BotProfileTab) => active && tab === of;
  const [visited, setVisited] = useState<ReadonlySet<BotProfileTab>>(
    () => new Set([tab]),
  );
  if (!visited.has(tab)) setVisited(new Set(visited).add(tab));

  const handleTabChange = useCallback(
    (groupValue: unknown[]) => {
      // Pressing the selected tab would clear the group; one tab is always shown.
      const [value] = groupValue;
      if (isProfileTab(value)) setTab(bot.hostId, bot.id, value);
    },
    [bot.hostId, bot.id, setTab],
  );

  const labels: Record<BotProfileTab, ReactNode> = {
    activity: (
      <>
        {t("activity")}
        {unread > 0 ? (
          <span
            className="min-w-4 rounded-full bg-primary px-1 text-center font-medium text-[10px] text-primary-foreground leading-4"
            title={t("unreadCount", { count: unread })}
          >
            <span aria-hidden>{unread > 99 ? "99+" : unread}</span>
            <span className="sr-only">
              {t("unreadCount", { count: unread })}
            </span>
          </span>
        ) : null}
      </>
    ),
    memory: t("memory"),
    schedules: t("schedules"),
    settings: t("settings"),
  };

  const renderTab = (value: BotProfileTab) => {
    if (value === "activity") {
      return <BotActivityTab active={shown("activity")} bot={bot} />;
    }
    if (value === "schedules") {
      return <BotSchedulesTab active={shown("schedules")} bot={bot} />;
    }
    if (value === "memory") {
      return (
        <BotMemoryTab
          active={shown("memory")}
          name={bot.name}
          project={project}
        />
      );
    }
    return <BotSettingsTab bot={bot} />;
  };

  return (
    <BotPanelFrame
      expanded={expanded}
      icon={Bot}
      onClosePanel={onClosePanel}
      onToggleExpanded={onToggleExpanded}
      tabs={
        <ToggleGroup
          aria-label={t("profile")}
          className="min-w-0"
          onValueChange={handleTabChange}
          size="sm"
          value={[tab]}
        >
          {BOT_PROFILE_TABS.map((value) => (
            <ToggleGroupItem key={value} value={value}>
              {labels[value]}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      }
      title={bot.name}
    >
      <div className="@container p-3">
        {BOT_PROFILE_TABS.map((value) =>
          visited.has(value) ? (
            <div className={cn(tab !== value && "hidden")} key={value}>
              {renderTab(value)}
            </div>
          ) : null,
        )}
      </div>
    </BotPanelFrame>
  );
};
