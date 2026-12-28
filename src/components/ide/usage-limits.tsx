import type { UsageLimitWindow } from "@dream/protocol/types/providers.js";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import type { AiProvider } from "@/types/ide";
import { useIdeStore } from "./ide-store";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

function resetTime(limit: UsageLimitWindow, fetchedAt: number) {
  const absolute = Date.parse(limit.resetAt ?? "");
  if (Number.isFinite(absolute)) return absolute;
  const seconds = limit.resetAfterSeconds;
  if (typeof seconds !== "number") return null;
  const relative = new Date(fetchedAt + seconds * 1000).getTime();
  return Number.isFinite(relative) ? relative : null;
}

function WindowDots({
  label,
  remaining,
}: {
  label: string;
  remaining: number;
}) {
  const format = useFormatter();
  const weekly = label.startsWith("Weekly");
  if (!weekly && !label.startsWith("5h")) return null;
  const starts = weekly ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4];
  const units = Math.min(starts.length, remaining / (weekly ? DAY : HOUR));
  const title = format.number(starts.length, {
    style: "unit",
    unit: weekly ? "day" : "hour",
    unitDisplay: "long",
  });

  return (
    <span
      aria-hidden
      className="inline-flex gap-[3px]"
      title={`${format.number(units, { maximumFractionDigits: 1 })} / ${title}`}
    >
      {starts.map((start) => {
        const fill = Math.round(100 * Math.min(1, Math.max(0, units - start)));
        return (
          <span
            className="size-[7px] rounded-full border border-current bg-clip-padding"
            key={start}
            style={{
              backgroundImage: `linear-gradient(to right, currentColor ${fill}%, transparent ${fill}%)`,
            }}
          />
        );
      })}
    </span>
  );
}

function UsageLimitRow({
  limit,
  fetchedAt,
  now,
  compact,
}: {
  limit: UsageLimitWindow;
  fetchedAt: number;
  now: number;
  compact: boolean;
}) {
  const format = useFormatter();
  const t = useTranslations("usage");
  const percent = Math.max(0, Math.min(100, limit.usedPercent));
  const reset = resetTime(limit, fetchedAt);
  const remaining = reset === null ? 0 : Math.max(0, reset - now);
  const unit = (value: number, unit: "day" | "hour" | "minute") =>
    format.number(value, { style: "unit", unit, unitDisplay: "narrow" });
  const countdown = () => {
    if (!remaining) return t("resetsNow");
    const minutes = Math.floor(remaining / 60_000);
    const hours = Math.floor(remaining / HOUR);
    const duration =
      remaining >= DAY
        ? `${unit(Math.floor(remaining / DAY), "day")} ${unit(hours % 24, "hour")}`
        : hours > 0
          ? `${unit(hours, "hour")} ${unit(minutes % 60, "minute")}`
          : unit(minutes, "minute");
    return t("resetsIn", { duration });
  };
  const label = compact ? limit.label : overviewLabel(limit.label);

  return (
    <div>
      <div
        className={cn(
          "flex justify-between gap-2",
          compact ? "mb-1.5 text-xs" : "mb-1 text-[13px]",
        )}
      >
        <span className="[overflow-wrap:anywhere]">{label}</span>
        <span className="shrink-0">
          {t("percentUsed", {
            percent: compact ? percent : Math.round(limit.usedPercent),
          })}
        </span>
      </div>
      <div
        className={cn(
          "h-1.5 overflow-hidden rounded-full",
          compact ? "bg-muted" : "bg-surface-200 dark:bg-[#2e303a]",
        )}
      >
        <div
          className={cn(
            "h-full rounded-full motion-safe:transition-[width] motion-safe:duration-300",
            compact
              ? "bg-black dark:bg-white"
              : percent > 80
                ? "bg-[#ef4444]"
                : percent > 50
                  ? "bg-[#eab308]"
                  : "bg-[#22c55e]",
          )}
          style={{ width: `${percent}%` }}
        />
      </div>
      {reset !== null ? (
        <div
          className={cn(
            "flex flex-wrap items-center justify-between gap-x-2",
            compact
              ? "mt-1.5 text-[11px] text-muted-foreground"
              : "mt-[3px] text-[12px] text-surface-600 dark:text-[#9096a3]",
          )}
        >
          <span className="inline-flex items-center gap-2">
            {countdown()}
            {!compact && <WindowDots label={label} remaining={remaining} />}
          </span>
          <time dateTime={new Date(reset).toISOString()}>
            {format.dateTime(reset, {
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
              month: "short",
            })}
          </time>
        </div>
      ) : compact ? (
        <div className="mt-1.5 text-[11px] text-muted-foreground">
          {t("resetUnavailable")}
        </div>
      ) : null}
    </div>
  );
}

// The card heading already names Go. Older Hosts also put the model
// before the window, which would hide the hourly and weekly dots.
function overviewLabel(label: string) {
  return label
    .replace(/^Go (\w)/, (_, first: string) => first.toUpperCase())
    .replace(/^(.+) weekly limit$/, "Weekly limit ($1)")
    .replace(/^(.+) · (.+)$/, "$2 ($1)");
}

// Mounted only while the popover or dialog is open. Each provider can
// answer independently, including while another CLI is waiting on a login.
export function UsageLimits({
  provider,
  surface,
}: {
  provider: AiProvider;
  surface: "popover" | "overview";
}) {
  const t = useTranslations("usage");
  const result = useIdeStore((state) => state.planUsage[provider]);
  const connected = useIdeStore((state) => state.homeCatalog.loaded);
  const refreshPlanUsage = useIdeStore((state) => state.refreshPlanUsage);
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const refresh = () => {
      setNow(Date.now());
      if (connected) void refreshPlanUsage(provider);
    };
    refresh();
    const timer = window.setInterval(refresh, 60_000);
    return () => window.clearInterval(timer);
  }, [connected, provider, refreshPlanUsage]);

  if (!result && connected) {
    // The overview shows progress in the card header.
    if (surface === "overview") return null;
    return <Spinner className="mx-auto my-2 text-muted-foreground" />;
  }
  if (!result?.limits?.length) {
    return (
      <p className="text-[12px] text-muted-foreground [overflow-wrap:anywhere]">
        {result?.error || t("unavailable")}
      </p>
    );
  }
  const fetchedAt = Date.parse(result.fetchedAt ?? "") || now;
  const compact = surface === "popover";
  return (
    <div className={compact ? "space-y-4" : "space-y-3"}>
      {result.limits.map((limit) => (
        <UsageLimitRow
          key={limit.label}
          limit={limit}
          compact={compact}
          now={now}
          fetchedAt={fetchedAt}
        />
      ))}
      {!compact && (result.error || result.status === "unavailable") && (
        <p className="text-[12px] text-muted-foreground [overflow-wrap:anywhere]">
          {result.error || t("unavailable")}
        </p>
      )}
    </div>
  );
}
