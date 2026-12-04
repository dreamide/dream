// A Bot's avatar that also says what it is doing: a ring while it works or
// waits on its user, a mark when its last turn failed, dimmed while its Host
// is away. The Bots sidebar and the Bot header show it.
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { BotAvatar } from "./bot-avatar";
import type { HostBot } from "./bot-catalog";
import type { BotStatus } from "./bot-status";

/** The status's label, for the avatar and the row's description. */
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

const RING: Partial<Record<BotStatus, string>> = {
  waiting: "ring-amber-500",
  working: "ring-blue-500",
};

export const BotStatusAvatar = ({
  bot,
  className,
  status,
}: {
  bot: Pick<HostBot, "avatar" | "id" | "name">;
  /** The avatar's size and text; the ring and mark scale with it. */
  className?: string;
  status: BotStatus;
}) => {
  const label = useBotStatusLabel()(status);
  const ring = RING[status];
  return (
    // Decorative: where it is shown, the status is in words beside it.
    <span
      aria-hidden
      className="relative flex shrink-0"
      title={status === "idle" ? undefined : label}
    >
      <BotAvatar
        bot={bot}
        className={cn(
          className,
          status === "away" && "opacity-50 grayscale",
          ring && "ring-2 ring-offset-2 ring-offset-background",
          ring,
          status === "working" && "animate-pulse",
        )}
      />
      {status === "failed" ? (
        <span
          aria-hidden
          className="absolute -right-0.5 -bottom-0.5 size-2.5 rounded-full bg-red-500 ring-2 ring-background"
        />
      ) : null}
    </span>
  );
};
