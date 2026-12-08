// The active Bot in the app header: who it is and what it is doing. Clicking
// opens its settings. Each chat's own title and menu stay in ChatPanelHeader.
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ProjectConfig } from "@/types/ide";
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
  const hostChoices = useHostChoices();

  if (!bot) {
    return <div className="min-w-0 flex-1 [-webkit-app-region:drag]" />;
  }

  const host =
    bot.hostId === LOCAL_HOST_ID
      ? null
      : (hostChoices.find((item) => item.id === bot.hostId)?.label ??
        bot.hostId);
  const subtitle = [status === "idle" ? null : statusLabel(status), host]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="flex min-w-0 flex-1 items-center pl-1 [-webkit-app-region:drag]">
      <div className="flex min-w-0 items-center gap-2 [-webkit-app-region:no-drag]">
        <button
          aria-label={t("editBot")}
          className="flex min-w-0 items-center gap-2 rounded-md text-left text-sm leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => showEditBotDialog(bot)}
          title={t("editBot")}
          type="button"
        >
          <BotStatusAvatar
            bot={bot}
            className="size-7 text-xs"
            status={status}
          />
          <span className="truncate font-medium">{bot.name}</span>
          <BotStatusIndicator status={status} />
        </button>
        {subtitle ? (
          <span className="truncate text-muted-foreground text-xs">
            · {subtitle}
          </span>
        ) : null}
      </div>
    </div>
  );
};
