import { RotateCw, Square } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { type ApiResponseOf, apiClient } from "@/lib/api-client";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { desktopErrorMessage } from "@/lib/electron";
import type { DesktopApi, LocalHostAction, LocalHostStatus } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { hostHasCapability } from "../store/host-capabilities";

type RemoteStatus = ApiResponseOf<"hostStatus">;
type Action = "restart" | "stop";
/** The running process this device may restart or stop. */
type ControllableHost = {
  instance: string | number;
  workload?: RemoteStatus["workload"];
};
/** An action waiting for confirmation, and the process it was chosen for. */
export type HostActionRequest = { action: Action; instance: string | number };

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
  const [busy, setBusy] = useState<LocalHostAction>();
  const [failure, setFailure] = useState("");
  const { status, setStatus, error } = useHostStatus<LocalHostStatus>(
    busy || desktop.hostMode === "in-process"
      ? null
      : desktop.getLocalHostStatus,
  );
  /** Whether the action succeeded. A failure is left in `error`. */
  async function run(action: LocalHostAction, value?: boolean | number) {
    setBusy(action);
    setFailure("");
    try {
      setStatus(await desktop.controlLocalHost(action, value));
      return true;
    } catch (cause) {
      setFailure(desktopErrorMessage(cause));
      return false;
    } finally {
      setBusy(undefined);
    }
  }
  return { status, busy, error: failure || error, run };
}

const readRemoteStatus = () =>
  apiClient.hostStatus({}, { signal: AbortSignal.timeout(10000) });

/** The External Host this window is on. Any other saved Host is not asked. */
export function useRemoteHost({
  name,
  selected,
}: {
  name: string;
  selected: boolean;
}) {
  const connection = useTranslations("hostConnection");
  const t = useTranslations("settings");
  const ready = useConnectionState().status === "ready" && selected;
  const supported = hostHasCapability("host-controls");
  const { status, error } = useHostStatus(
    ready && supported ? readRemoteStatus : null,
  );
  const instanceId = status?.instanceId;
  // Belongs to one process: a Host that came back has nothing to report.
  const [failure, setFailure] = useState<{
    message: string;
    instanceId: string;
  }>();
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<{
    action: Action;
    instanceId: string;
  }>();

  // A successful request is only an acknowledgement. Wait for a different
  // process before showing the host as restarted.
  useEffect(() => {
    if (!pending) return;
    if (instanceId && instanceId !== pending.instanceId) {
      setPending(undefined);
      return;
    }
    if (pending.action === "stop") return;
    const timer = window.setTimeout(() => {
      setPending(undefined);
      setFailure({
        message: connection("disconnectedFrom", { host: name }),
        instanceId: pending.instanceId,
      });
    }, 60000);
    return () => window.clearTimeout(timer);
  }, [pending, instanceId, name, connection]);

  async function run(action: Action) {
    if (!status || busy) return;
    const request = { action, instanceId: status.instanceId };
    setBusy(true);
    setFailure(undefined);
    try {
      await apiClient.controlHost(request);
      setPending(request);
    } catch (cause) {
      setFailure({
        message: desktopErrorMessage(cause),
        instanceId: request.instanceId,
      });
    } finally {
      setBusy(false);
    }
  }

  let notice = "";
  if (pending)
    notice =
      pending.action === "restart"
        ? connection("reconnectingTo", { host: name })
        : t("remoteStopNotice", { host: name });
  return {
    status: ready && !pending ? status : undefined,
    /** Too old to report its status or take a request. */
    outdated: ready && !supported,
    busy: busy || pending?.action === "restart",
    notice,
    error: pending
      ? ""
      : (failure?.instanceId === instanceId && failure?.message) ||
        (ready ? error : ""),
    run,
  };
}

export function HostActionItems({
  host,
  disabled,
  onRequest,
}: {
  host: ControllableHost;
  disabled: boolean;
  onRequest: (request: HostActionRequest) => void;
}) {
  const t = useTranslations("settings");
  const { instance } = host;
  return (
    <>
      <DropdownMenuItem
        disabled={disabled}
        onClick={() => onRequest({ action: "restart", instance })}
      >
        <RotateCw /> {t("restartHost")}
      </DropdownMenuItem>
      <DropdownMenuItem
        disabled={disabled}
        onClick={() => onRequest({ action: "stop", instance })}
      >
        <Square /> {t("stopHost")}
      </DropdownMenuItem>
    </>
  );
}

/** Says what the action would interrupt, kept current while it is open. */
export function HostActionDialog({
  request,
  host,
  remote,
  disabled,
  onConfirm,
  onClose,
}: {
  request?: HostActionRequest;
  host: ControllableHost | null;
  /** Names an External Host. This computer needs no name. */
  remote?: { name: string; origin: string };
  disabled: boolean;
  onConfirm: (action: Action) => void;
  onClose: () => void;
}) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  if (!request) return null;
  const stop = request.action === "stop";
  const changed = request.instance !== host?.instance;
  let title = stop ? t("stopHostTitle") : t("restartHostTitle");
  if (remote)
    title = stop
      ? t("stopNamedHost", { host: remote.name })
      : t("restartNamedHost", { host: remote.name });
  const facts = [
    // A Host saved without a name is already titled by its address.
    remote && !remote.origin.endsWith(`//${remote.name}`) && remote.origin,
    host?.workload && t("hostWorkload", host.workload),
  ].filter(Boolean);
  return (
    <ConfirmationDialog
      open
      cancelLabel={common("cancel")}
      confirmLabel={stop ? t("stopHost") : t("restartHost")}
      title={title}
      description={
        changed ? (
          t("hostProcessChanged")
        ) : (
          <>
            {facts.length > 0 && (
              <span className="mb-2 block text-foreground">
                {facts.join(" · ")}
              </span>
            )}
            {t("interruptHostDescription")}{" "}
            {remote &&
              (stop
                ? t("remoteStopNotice", { host: remote.name })
                : t("remoteRestartNotice"))}
          </>
        )
      }
      onConfirm={() => {
        onClose();
        if (!changed) onConfirm(request.action);
      }}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      disabled={disabled || changed}
      variant="destructive"
    />
  );
}
