// A Bot's avatar (dimmed while its Host is away) and Dream's dots-and-spinners
// status indicator for Bots. The Bots sidebar and the Bot header show them.
import { useTranslations } from "next-intl";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import { cn } from "@/lib/utils";
import { BotAvatar } from "./bot-avatar";
import type { HostBot } from "./bot-catalog";
import type { BotStatus } from "./bot-status";

/** The status's label, for tooltips and row descriptions. */
export const useBotStatusLabel = () => {
  const t = useTranslations("bots");
  return (status: BotStatus) =>
    ({
      away: t("statusAway"),
      failed: t("statusFailed"),
      idle: t("statusIdle"),
      waiting: t("statusWaiting"),
      working: t("statusWorking"),
    })[status];
};

export const BotStatusAvatar = ({
  bot,
  className,
  status,
}: {
  bot: Pick<HostBot, "avatar" | "id" | "name">;
  className?: string;
  status: BotStatus;
}) => {
  const label = useBotStatusLabel()(status);
  return (
    <span
      aria-hidden
      className="relative flex shrink-0"
      title={status === "idle" ? undefined : label}
    >
      <BotAvatar
        bot={bot}
        className={cn(className, status === "away" && "opacity-50 grayscale")}
      />
    </span>
  );
};

/** Status dot or spinner for a Bot, matching ChatStatusIndicator. */
export const BotStatusIndicator = ({
  finished = false,
  status,
  unreadLabel,
}: {
  finished?: boolean;
  status: BotStatus;
  unreadLabel?: string;
}) => {
  const t = useTranslations("bots");
  const label = useBotStatusLabel()(status);
  if (status === "waiting") {
    return <StatusDot aria-label={label} color="amber" pulse title={label} />;
  }
  if (status === "working") {
    return (
      <span className="inline-flex shrink-0" title={label}>
        <Spinner
          aria-label={label}
          className="size-3 shrink-0 text-muted-foreground"
        />
      </span>
    );
  }
  if (status === "failed") {
    return (
      <StatusDot aria-label={label} color="red" pulse={false} title={label} />
    );
  }
  if (unreadLabel) {
    return (
      <StatusDot
        aria-label={unreadLabel}
        color="green"
        pulse
        title={unreadLabel}
      />
    );
  }
  if (finished) {
    return (
      <StatusDot
        aria-label={t("statusFinished")}
        color="green"
        pulse={false}
        title={t("statusFinished")}
      />
    );
  }
  return null;
};
