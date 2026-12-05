// The active Bot in the app header: who it is and what it is doing. Clicking
// its name from another chat returns to its home chat; double-clicking opens
// its settings. Each chat's own title and menu stay in ChatPanelHeader.
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ProjectConfig } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { useBotOfProject } from "./bot-catalog";
import { showEditBotDialog } from "./bot-dialog-state";
import { useBotStatuses } from "./bot-status";
import {
  BotStatusAvatar,
  BotStatusIndicator,
  useBotStatusLabel,
} from "./bot-status-avatar";

export const BotHeader = ({ project }: { project: ProjectConfig }) => {
  const t = useTranslations("bots");
  const bot = useBotOfProject(project.id);
  const bots = useMemo(() => (bot ? [bot] : []), [bot]);
  const statuses = useBotStatuses(bots);
  const status = (bot && statuses.get(bot.id)) || "idle";
  const statusLabel = useBotStatusLabel();
  const activeChatId = useIdeStore(
    (s) =>
      s.projects.find((item) => item.id === project.id)?.ui.activeChatId ??
      null,
  );
  const setActiveChatId = useIdeStore((s) => s.setActiveChatId);
  const hostChoices = useHostChoices();

  if (!bot) {
    return <div className="min-w-0 flex-1 [-webkit-app-region:drag]" />;
  }

  const onHomeChat = !activeChatId || activeChatId === bot.homeChatId;
  const host =
    bot.hostId === LOCAL_HOST_ID
      ? null
      : (hostChoices.find((item) => item.id === bot.hostId)?.label ??
        bot.hostId);
  const subtitle = [status === "idle" ? null : statusLabel(status), host]
    .filter(Boolean)
    .join(" · ");
  const showHome = () => setActiveChatId(project.id, bot.homeChatId);

  return (
    <div className="flex min-w-0 flex-1 items-center pl-1 [-webkit-app-region:drag]">
      <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
        <button
          aria-label={t("settings")}
          className="shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onDoubleClick={() => showEditBotDialog(bot)}
          type="button"
        >
          <BotStatusAvatar
            bot={bot}
            className="size-7 text-xs"
            status={status}
          />
        </button>
        <div className="flex min-w-0 items-center gap-1.5 text-sm leading-5">
          <button
            className="truncate text-left font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={onHomeChat ? undefined : showHome}
            onDoubleClick={() => showEditBotDialog(bot)}
            title={onHomeChat ? undefined : t("backTo", { name: bot.name })}
            type="button"
          >
            {bot.name}
          </button>
          <BotStatusIndicator status={status} />
          {subtitle ? (
            <span className="truncate text-muted-foreground text-xs">
              · {subtitle}
            </span>
          ) : null}
        </div>
      </div>
    </div>
  );
};
