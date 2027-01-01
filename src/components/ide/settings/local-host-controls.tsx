import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { desktopErrorMessage } from "@/lib/electron";
import { cn } from "@/lib/utils";
import type { DesktopApi, LocalHostAction, LocalHostStatus } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import {
  SettingsControlRow,
  SettingsGroup,
  SettingsSwitchRow,
} from "./settings-shared";

/** The Host this desktop runs: its state, lifecycle and automatic startup. */
export function LocalHostControls({ desktop }: { desktop: DesktopApi }) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const [status, setStatus] = useState<LocalHostStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [pollError, setPollError] = useState("");
  const [confirming, setConfirming] = useState<{
    action: "stop" | "restart";
    pid: number;
  } | null>(null);
  const [expanded, setExpanded] = useState(false);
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
    const refresh = () =>
      void update(
        expanded
          ? desktop.controlLocalHost("tail")
          : desktop.getLocalHostStatus(),
      );
    refresh();
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(refresh, 5000);
    return () => {
      latest.current += 1;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [busy, desktop, expanded, update]);

  const run = async (action: LocalHostAction, value?: boolean | number) => {
    setBusy(true);
    latest.current += 1;
    try {
      const next = await desktop.controlLocalHost(action, value);
      latest.current += 1;
      setStatus((prior) =>
        expanded && prior
          ? {
              ...next,
              log: prior.log,
              logPath: prior.logPath,
              dataDirectory: prior.dataDirectory,
              database: prior.database,
            }
          : next,
      );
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

  const details = status.running
    ? [
        status.version && `v${status.version}`,
        `PID ${status.pid}`,
        `127.0.0.1:${status.port}`,
      ]
        .filter(Boolean)
        .join(" · ")
    : null;

  const workload =
    status.running && status.workload ? t("hostWorkload", status.workload) : "";
  return (
    <div className="space-y-3">
      <SettingsGroup>
        <SettingsControlRow
          controlClassName="flex-wrap gap-2 @2xl:w-auto"
          label={t("hostOnThisComputer")}
          description={
            <>
              <span className="flex flex-wrap items-center gap-2">
                {busy ? (
                  <Spinner className="size-3" />
                ) : (
                  <span
                    aria-hidden
                    className={cn(
                      "size-2 rounded-full",
                      status.running ? "bg-emerald-500" : "bg-surface-500",
                    )}
                  />
                )}
                <span role="status">
                  {status.running
                    ? t("hostRunning")
                    : status.problem
                      ? common("unknown")
                      : t("hostStopped")}
                </span>
                {details ? <span className="text-xs">{details}</span> : null}
              </span>
              {status.running && status.external ? (
                <p>{t("hostManagedElsewhere")}</p>
              ) : null}
              {workload && <p>{workload}</p>}
              {status.running && status.stale && (
                <p className="mt-1 text-amber-700 dark:text-amber-400">
                  {t("hostRestartNeeded")} ·{" "}
                  {status.stale === "code"
                    ? t("hostCodeChanged")
                    : status.stale === "version"
                      ? `v${status.version} → v${status.bundledVersion}`
                      : status.stale === "protocol"
                        ? t("hostProtocol", { version: status.protocol ?? "?" })
                        : t("hostBuildUnknown")}
                </p>
              )}
              {status.problem ? <p>{status.problem}</p> : null}
            </>
          }
        >
          {!status.running ? (
            <Button
              disabled={busy || Boolean(status.problem)}
              onClick={() => void run("start")}
              type="button"
            >
              {t("startHost")}
            </Button>
          ) : status.external ? null : (
            <>
              <Button
                disabled={busy}
                onClick={() =>
                  setConfirming({ action: "restart", pid: status.pid })
                }
                type="button"
                variant="outline"
              >
                {t("restartHost")}
              </Button>
              <Button
                disabled={busy}
                onClick={() =>
                  setConfirming({ action: "stop", pid: status.pid })
                }
                type="button"
                variant="outline"
              >
                {t("stopHost")}
              </Button>
            </>
          )}
        </SettingsControlRow>
        <SettingsSwitchRow
          disabled={busy}
          checked={status.automatic}
          description={t("startHostAutomaticallyDescription")}
          label={t("startHostAutomatically")}
          onCheckedChange={(checked) => {
            if (!busy) void run("automatic", checked);
          }}
        />
        <details
          onToggle={(event) => setExpanded(event.currentTarget.open)}
          className="px-4 py-3 text-sm"
        >
          <summary className="cursor-pointer font-medium">
            {t("hostDetails")}
          </summary>
          {expanded && (
            <div className="mt-3 space-y-2 text-muted-foreground text-xs wrap-anywhere">
              {status.running && (
                <>
                  <p>
                    {status.external ? t("hostManagedElsewhere") : "Dream"} ·{" "}
                    {t("hostProtocol", { version: status.protocol ?? "?" })}
                    {status.startedAt &&
                      ` · ${t("hostStarted", { time: new Date(status.startedAt).toLocaleString() })}`}
                  </p>
                  {status.remote && (
                    <p>
                      {t("hostRemote", { state: status.remote })}{" "}
                      {status.remoteOrigin && (
                        <span className="select-text">
                          {status.remoteOrigin}
                        </span>
                      )}
                      {status.remotePort && ` · 127.0.0.1:${status.remotePort}`}
                    </p>
                  )}
                  {status.idleTimeout !== undefined && (
                    <p>{t("hostIdle", { seconds: status.idleTimeout })}</p>
                  )}
                </>
              )}
              <p className="font-mono select-text">{status.dataDirectory}</p>
              <p className="font-mono select-text">{status.database}</p>
              <div className="flex items-center justify-between gap-2">
                <code className="select-text">{status.logPath}</code>
                <Button
                  disabled={busy}
                  onClick={() => void run("logs")}
                  type="button"
                  variant="outline"
                  size="sm"
                >
                  {t("showHostLog")}
                </Button>
              </div>
              {status.log && (
                <pre className="max-h-60 overflow-y-auto rounded-md bg-muted p-3 whitespace-pre-wrap select-text">
                  {status.log}
                </pre>
              )}
            </div>
          )}
        </details>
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
              : [workload, t("interruptHostDescription")]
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
