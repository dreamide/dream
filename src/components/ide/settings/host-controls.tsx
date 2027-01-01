import {
  ChevronRight,
  FileText,
  Info,
  Play,
  RotateCw,
  Square,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { type ApiResponseOf, apiClient } from "@/lib/api-client";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { desktopErrorMessage } from "@/lib/electron";
import { cn } from "@/lib/utils";
import type { DesktopApi, LocalHostAction, LocalHostStatus } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { hostHasCapability } from "../store/host-capabilities";
import { SettingsGroup } from "./settings-shared";

type RemoteStatus = ApiResponseOf<"hostStatus">;
type Action = "restart" | "stop";

function useHostStatus<T>(read: (() => Promise<T>) | null) {
  const [status, setStatus] = useState<T>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!read) return;
    let live = true;
    let pending = false;
    const refresh = async () => {
      if (pending) return;
      pending = true;
      try {
        const result = await read();
        if (live) {
          setStatus(result);
          setError("");
        }
      } catch (cause) {
        if (live) setError(desktopErrorMessage(cause));
      } finally {
        pending = false;
      }
    };
    void refresh();
    window.addEventListener("focus", refresh);
    const interval = window.setInterval(refresh, 5000);
    return () => {
      live = false;
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
    };
  }, [read]);
  return { status, setStatus, error };
}

export function useLocalHost(desktop: DesktopApi) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const { status, setStatus, error } = useHostStatus(
    busy || desktop.hostMode === "in-process"
      ? null
      : desktop.getLocalHostStatus,
  );
  async function run(action: LocalHostAction, value?: boolean | number) {
    setBusy(true);
    setFailure("");
    try {
      setStatus(await desktop.controlLocalHost(action, value));
    } catch (cause) {
      setFailure(desktopErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }
  return { status, busy, error: failure || error, run };
}

export function LocalHostControls({ desktop }: { desktop: DesktopApi }) {
  const t = useTranslations("settings");
  const { status, error, busy, run } = useLocalHost(desktop);
  if (desktop.hostMode === "in-process")
    return <p>{t("hostManagedElsewhere")}</p>;
  return (
    <>
      {status ? (
        <HostControls
          name={t("thisComputer")}
          status={status}
          busy={busy}
          onStart={() => void run("start")}
          onLogs={() => void run("logs")}
          onAction={(action) => {
            if (status.running) void run(action, status.pid);
          }}
        />
      ) : (
        !error && <Spinner />
      )}
      {error && <FieldError>{error}</FieldError>}
    </>
  );
}

const readRemoteStatus = () =>
  apiClient.hostStatus({}, { signal: AbortSignal.timeout(10000) });

export function RemoteHostControls({
  name,
  origin,
}: {
  name: string;
  origin: string;
}) {
  const t = useTranslations("settings");
  const connection = useTranslations("hostConnection");
  const ready = useConnectionState().status === "ready";
  const supported = hostHasCapability("host-controls");
  const { status, error } = useHostStatus(
    ready && supported ? readRemoteStatus : null,
  );
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{
    action: Action;
    instanceId: string;
  }>();

  // A successful request is only an acknowledgement. Wait for a different
  // process before showing the host as restarted.
  const instanceId = status?.instanceId;
  useEffect(() => {
    if (!pending) return;
    if (instanceId && instanceId !== pending.instanceId) {
      setPending(undefined);
      return;
    }
    if (pending.action === "stop") return;
    const timer = window.setTimeout(() => {
      setPending(undefined);
      setFailure(connection("disconnectedFrom", { host: name }));
    }, 60000);
    return () => window.clearTimeout(timer);
  }, [pending, instanceId, name, connection]);

  async function run(action: Action) {
    if (!status || busy) return;
    const request = { action, instanceId: status.instanceId };
    setBusy(true);
    setFailure("");
    try {
      await apiClient.controlHost(request);
      setPending(request);
    } catch (cause) {
      setFailure(desktopErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  if (pending)
    return (
      <div role="status" className="flex items-center gap-2 text-sm">
        {pending.action === "restart" ? (
          <>
            <Spinner />
            {connection("reconnectingTo", { host: name })}
          </>
        ) : (
          t("remoteStopNotice", { host: name })
        )}
      </div>
    );
  if (!ready)
    return (
      <p role="status">{connection("disconnectedFrom", { host: name })}</p>
    );
  if (!supported)
    return (
      <p className="text-muted-foreground text-sm">
        {t("hostControlsUnavailable")}
      </p>
    );
  return (
    <>
      {status && !error ? (
        <HostControls
          name={name}
          origin={origin}
          status={{ ...status, running: true }}
          busy={busy}
          onAction={run}
        />
      ) : (
        !error && <Spinner />
      )}
      {(failure || error) && <FieldError>{failure || error}</FieldError>}
    </>
  );
}

function HostControls({
  name,
  origin,
  status,
  busy,
  onAction,
  onStart,
  onLogs,
}: {
  name: string;
  origin?: string;
  status: LocalHostStatus | (RemoteStatus & { running: true });
  busy: boolean;
  onAction: (action: Action) => void;
  onStart?: () => void;
  onLogs?: () => void;
}) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const format = useFormatter();
  const [confirming, setConfirming] = useState<{
    action: Action;
    instance: string | number;
  }>();
  const remote = "instanceId" in status ? status : null;
  const instance =
    "instanceId" in status
      ? status.instanceId
      : status.running
        ? status.pid
        : null;
  const managedElsewhere =
    "instanceId" in status
      ? !status.controllable
      : status.running && status.external;
  const canControl = !managedElsewhere && (!remote || remote.manager);
  const stale = "stale" in status && status.stale;
  const problem = "problem" in status && status.problem;
  const changed = instance !== confirming?.instance || !canControl;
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
        "remote" in status &&
          status.remote &&
          t("hostRemote", { state: status.remote }),
        idleLabel(status.idleTimeout),
      ].filter((detail): detail is string => Boolean(detail))
    : [];

  return (
    <div className="space-y-3">
      <SettingsGroup
        label={
          remote
            ? [t("externalHost"), remote.manager && t("hostManager")]
                .filter(Boolean)
                .join(" · ")
            : t("localHost")
        }
      >
        <div className="@container space-y-4 p-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="min-w-0 flex-1 basis-52 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <h4 className="font-medium text-sm wrap-anywhere">{name}</h4>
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
                    : problem
                      ? common("unknown")
                      : t("hostStopped")}
                </Badge>
              </div>
              {origin && (
                <p className="select-text text-muted-foreground text-xs wrap-anywhere">
                  {origin}
                </p>
              )}
              {status.running && status.startedAt && (
                <p className="text-muted-foreground text-xs">
                  {t("hostStarted", {
                    time: format.relativeTime(
                      new Date(status.startedAt),
                      new Date(),
                    ),
                  })}
                </p>
              )}
            </div>
            {!status.running ? (
              <Button
                disabled={busy || Boolean(problem)}
                onClick={onStart}
                size="sm"
              >
                <Play /> {t("startHost")}
              </Button>
            ) : (
              canControl &&
              instance !== null && (
                <div className="flex flex-wrap gap-2">
                  <Button
                    disabled={busy}
                    onClick={() =>
                      setConfirming({ action: "restart", instance })
                    }
                    size="sm"
                    variant="outline"
                  >
                    <RotateCw /> {t("restartHost")}
                  </Button>
                  <Button
                    disabled={busy}
                    onClick={() => setConfirming({ action: "stop", instance })}
                    size="sm"
                    variant="outline"
                    className="text-destructive hover:text-destructive"
                  >
                    <Square /> {t("stopHost")}
                  </Button>
                </div>
              )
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
          {managedElsewhere && (
            <p className="text-muted-foreground text-sm">
              {t("hostManagedElsewhere")}
            </p>
          )}
          {"stale" in status && stale && (
            <Alert
              role="status"
              className="border-warning-border/50 bg-warning-surface/40 px-3 py-2.5 text-warning-foreground"
            >
              <Info aria-hidden />
              <AlertTitle>{t("hostRestartNeeded")}</AlertTitle>
              <AlertDescription className="text-warning-foreground/80 text-xs">
                {stale === "code"
                  ? t("hostCodeChanged")
                  : stale === "version"
                    ? `v${status.version} → v${status.bundledVersion}`
                    : stale === "protocol"
                      ? t("hostProtocol", { version: status.protocol ?? "?" })
                      : t("hostBuildUnknown")}
              </AlertDescription>
            </Alert>
          )}
          {problem && (
            <p className="text-destructive text-sm wrap-anywhere">{problem}</p>
          )}
        </div>

        {(details.length > 0 || onLogs) && (
          <details className="group px-4 py-3 text-sm">
            <summary className="flex cursor-pointer list-none items-center gap-2 font-medium">
              <ChevronRight className="size-4 transition-transform group-open:rotate-90" />
              {t("hostDetails")}
            </summary>
            <ul className="mt-3 space-y-1 text-muted-foreground text-xs">
              {details.map((detail) => (
                <li key={detail}>{detail}</li>
              ))}
            </ul>
            {onLogs && (
              <Button
                variant="outline"
                size="sm"
                className="mt-3"
                disabled={busy}
                onClick={onLogs}
              >
                <FileText />
                {t("showHostLog")}
              </Button>
            )}
          </details>
        )}
      </SettingsGroup>
      {confirming && (
        <ConfirmationDialog
          open
          cancelLabel={common("cancel")}
          confirmLabel={
            confirming.action === "stop" ? t("stopHost") : t("restartHost")
          }
          title={
            confirming.action === "stop"
              ? remote
                ? t("stopNamedHost", { host: name })
                : t("stopHostTitle")
              : remote
                ? t("restartNamedHost", { host: name })
                : t("restartHostTitle")
          }
          description={
            changed
              ? t("hostProcessChanged")
              : [
                  origin,
                  workload && t("hostWorkload", workload),
                  t("interruptHostDescription"),
                  remote &&
                    (confirming.action === "stop"
                      ? t("remoteStopNotice", { host: name })
                      : t("remoteRestartNotice")),
                ]
                  .filter(Boolean)
                  .join(" ")
          }
          onConfirm={() => {
            setConfirming(undefined);
            if (!changed) onAction(confirming.action);
          }}
          onOpenChange={(open) => {
            if (!open) setConfirming(undefined);
          }}
          disabled={busy || changed}
          variant="destructive"
        />
      )}
    </div>
  );
}
