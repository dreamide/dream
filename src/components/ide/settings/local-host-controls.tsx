import { Info, Play, RotateCw, Square } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { desktopErrorMessage } from "@/lib/electron";
import { cn } from "@/lib/utils";
import type { DesktopApi, LocalHostAction, LocalHostStatus } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { SettingsGroup } from "./settings-shared";

/** The Host this desktop runs: its state, lifecycle and automatic startup. */
export function LocalHostControls({ desktop }: { desktop: DesktopApi }) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const format = useFormatter();
  const [status, setStatus] = useState<LocalHostStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pollError, setPollError] = useState("");
  const [confirming, setConfirming] = useState<{
    action: "stop" | "restart";
    pid: number;
  } | null>(null);
  // Only the latest request may update the status.
  const latest = useRef(0);

  const update = useCallback(async (request: Promise<LocalHostStatus>) => {
    latest.current += 1;
    const id = latest.current;
    try {
      const next = await request;
      if (id !== latest.current) return;
      setStatus(next);
      setPollError("");
    } catch (error) {
      if (id === latest.current) setPollError(desktopErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    if (busy) return;
    const refresh = () => void update(desktop.getLocalHostStatus());
    refresh();
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(refresh, 5000);
    return () => {
      latest.current += 1;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [busy, desktop, update]);

  const run = async (action: LocalHostAction, value?: boolean | number) => {
    setBusy(true);
    latest.current += 1;
    try {
      const next = await desktop.controlLocalHost(action, value);
      latest.current += 1;
      setStatus(next);
      setError("");
    } catch (error) {
      latest.current += 1;
      setError(desktopErrorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  if (!status) {
    return pollError ? (
      <p role="alert" className="text-destructive text-sm wrap-anywhere">
        {pollError}
      </p>
    ) : (
      <Spinner className="size-5 text-muted-foreground" />
    );
  }

  const workload = status.running ? status.workload : undefined;
  const stats =
    workload &&
    ([
      [t("hostActiveTurns"), workload.turns],
      [t("hostTerminals"), workload.terminals],
      [t("hostClients"), workload.clients],
      [t("hostSchedules"), workload.schedules],
    ] as const);

  function idleLabel(seconds?: number) {
    if (seconds === undefined) return null;
    if (seconds === 0) return t("hostIdleDisabled");
    const duration =
      seconds % 3600 === 0
        ? format.number(seconds / 3600, { style: "unit", unit: "hour" })
        : seconds % 60 === 0
          ? format.number(seconds / 60, { style: "unit", unit: "minute" })
          : format.number(seconds, { style: "unit", unit: "second" });
    return t("hostIdle", { duration });
  }

  const details = status.running
    ? [
        status.version && `v${status.version}`,
        status.protocol != null &&
          t("hostProtocol", { version: status.protocol }),
        status.startedAt &&
          t("hostStarted", {
            time: format.dateTime(new Date(status.startedAt), {
              dateStyle: "short",
              timeStyle: "short",
            }),
          }),
        status.remote && t("hostRemote", { state: status.remote }),
        idleLabel(status.idleTimeout),
      ].filter((detail): detail is string => Boolean(detail))
    : [];

  return (
    <div className="space-y-3">
      <SettingsGroup label={t("localHost")}>
        <div className="@container space-y-4 p-4">
          <div className="space-y-1.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="font-medium text-sm">
                  {t("hostOnThisComputer")}
                </h4>
                <Badge
                  role="status"
                  variant="secondary"
                  className={cn(
                    "gap-1.5",
                    status.running &&
                      "bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400",
                  )}
                >
                  {busy ? (
                    <Spinner />
                  ) : (
                    <span
                      aria-hidden
                      className="size-1.5 rounded-full bg-current"
                    />
                  )}
                  {status.running
                    ? t("hostRunning")
                    : status.problem
                      ? common("unknown")
                      : t("hostStopped")}
                </Badge>
              </div>
              {!status.running ? (
                <Button
                  disabled={busy || Boolean(status.problem)}
                  onClick={() => void run("start")}
                  size="sm"
                  type="button"
                >
                  <Play aria-hidden className="size-3.5" />
                  {t("startHost")}
                </Button>
              ) : status.external ? null : (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      setConfirming({ action: "restart", pid: status.pid })
                    }
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <RotateCw aria-hidden className="size-3.5" />
                    {t("restartHost")}
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() =>
                      setConfirming({ action: "stop", pid: status.pid })
                    }
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <Square aria-hidden className="size-3" />
                    {t("stopHost")}
                  </Button>
                </div>
              )}
            </div>
            {details.length > 0 && (
              <ul className="flex flex-wrap gap-x-4 overflow-hidden text-muted-foreground text-xs leading-5">
                {details.map((detail) => (
                  <li
                    key={detail}
                    className="relative before:absolute before:-start-2 before:top-1/2 before:size-0.5 before:-translate-y-1/2 before:rounded-full before:bg-current"
                  >
                    {detail}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {stats && (
            <dl className="grid grid-cols-2 gap-y-3 rounded-lg bg-surface-50 py-3 @lg:grid-cols-4 dark:bg-surface-900">
              {stats.map(([label, count]) => (
                <div
                  key={label}
                  className="flex flex-col justify-between gap-0.5 border-surface-200 px-4 wrap-anywhere even:border-s @lg:not-first:border-s dark:border-surface-800"
                >
                  <dt className="text-muted-foreground text-xs">{label}</dt>
                  <dd className="font-medium text-lg tabular-nums">
                    {format.number(count)}
                  </dd>
                </div>
              ))}
            </dl>
          )}
          {status.running && status.external && (
            <p className="text-muted-foreground text-sm">
              {t("hostManagedElsewhere")}
            </p>
          )}
          {status.running && status.stale && (
            <Alert
              role="status"
              className="border-warning-border/50 bg-warning-surface/40 px-3 py-2.5 text-warning-foreground"
            >
              <Info aria-hidden />
              <AlertTitle>{t("hostRestartNeeded")}</AlertTitle>
              <AlertDescription className="text-warning-foreground/80 text-xs">
                {status.stale === "code"
                  ? t("hostCodeChanged")
                  : status.stale === "version"
                    ? `v${status.version} → v${status.bundledVersion}`
                    : status.stale === "protocol"
                      ? t("hostProtocol", { version: status.protocol ?? "?" })
                      : t("hostBuildUnknown")}
              </AlertDescription>
            </Alert>
          )}
          {status.problem && (
            <p className="text-destructive text-sm wrap-anywhere">
              {status.problem}
            </p>
          )}
        </div>
        <div className="flex items-center justify-between gap-4 px-4 py-3">
          <span className="space-y-1">
            <span className="block font-medium text-sm">
              {t("startHostAutomatically")}
            </span>
            <span className="block text-muted-foreground text-xs">
              {t("startHostAutomaticallyDescription")}
            </span>
          </span>
          <Switch
            aria-label={t("startHostAutomatically")}
            disabled={busy}
            checked={status.automatic}
            onCheckedChange={(checked) => {
              if (!busy) void run("automatic", checked);
            }}
          />
        </div>
      </SettingsGroup>
      {(error || pollError) && (
        <p role="alert" className="text-destructive text-sm wrap-anywhere">
          {error || pollError}
        </p>
      )}
      {confirming ? (
        <ConfirmationDialog
          cancelLabel={common("cancel")}
          confirmLabel={
            confirming.action === "stop" ? t("stopHost") : t("restartHost")
          }
          description={
            !status.running || status.pid !== confirming.pid
              ? t("hostProcessChanged")
              : [
                  workload && t("hostWorkload", workload),
                  t("interruptHostDescription"),
                ]
                  .filter(Boolean)
                  .join(". ")
          }
          onConfirm={() => {
            setConfirming(null);
            void run(confirming.action, confirming.pid);
          }}
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          disabled={!status.running || status.pid !== confirming.pid}
          open
          title={
            confirming.action === "stop"
              ? t("stopHostTitle")
              : t("restartHostTitle")
          }
          variant="destructive"
        />
      ) : null}
    </div>
  );
}
