import { useTranslations } from "next-intl";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { dismissBootScreen } from "@/lib/boot-screen";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import type {
  DesktopApi,
  HostConnectionResult,
  HostDestination,
  SavedHost,
} from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import {
  ExternalHostSetup,
  isHostRename,
} from "../settings/external-host-setup";

type HostPicker = {
  hosts: SavedHost[];
  starting: boolean;
  cancellable: boolean;
  retry?: HostDestination;
  error?: string;
  edit: (host?: SavedHost) => void;
  connect: (host?: HostDestination) => void;
  forget: (host: SavedHost) => void;
};

const Context = createContext<HostPicker | null>(null);
export const useHostPicker = () => useContext(Context);
export const hostLabel = (host: SavedHost) =>
  host.name || new URL(host.origin).host;

export function HostPickerProvider({ children }: { children: ReactNode }) {
  const desktop = getDesktopApi();
  return desktop ? (
    <DesktopPicker desktop={desktop}>{children}</DesktopPicker>
  ) : (
    children
  );
}

function DesktopPicker({
  desktop,
  children,
}: {
  desktop: DesktopApi;
  children: ReactNode;
}) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const connection = useTranslations("hostConnection");
  const [hosts, setHosts] = useState<SavedHost[]>([]);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(desktop.hostMode === "setup");
  const [cancellable, setCancellable] = useState(false);
  const [retry, setRetry] = useState<HostDestination>();
  const [removing, setRemoving] = useState<SavedHost>();
  // undefined closes the dialog, null is Local.
  const [target, setTarget] = useState<HostDestination | null>();
  const [result, setResult] = useState<HostConnectionResult>({});
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);

  useEffect(() => {
    let live = true;
    const setup = desktop.hostMode === "setup";
    const timer = setup
      ? window.setTimeout(dismissBootScreen, 1200)
      : undefined;
    async function initialize() {
      try {
        const list = await desktop.restartWithHost({ kind: "list" });
        if (!live) return;
        const entries = list.hosts ?? [];
        setHosts(entries);
        if (!setup) return;
        setCancellable(Boolean(list.cancellable));
        const next = await desktop.restartWithHost({ kind: "startup" });
        if (!live) return;
        if (next.connected) {
          window.location.reload();
          return;
        }
        setRetry(next.retry);
        setError(next.message ?? "");
        const failed =
          next.retry ??
          entries.find((entry) => entry.origin === desktop.externalOrigin);
        if (failed && (next.needsCode || next.replacement)) {
          setTarget(failed);
          setResult(next);
        }
      } catch (cause) {
        if (live) setError(desktopErrorMessage(cause));
      } finally {
        window.clearTimeout(timer);
        if (live && setup) {
          setStarting(false);
          dismissBootScreen();
        }
      }
    }
    void initialize();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [desktop]);

  function dismiss() {
    setTarget(undefined);
    setResult({});
  }

  async function submit(
    destination: HostDestination | null,
    code?: string,
    allowStop = false,
  ) {
    if (submitting.current) return;
    submitting.current = true;
    setTarget(destination);
    setBusy(true);
    setError("");
    try {
      const next = await desktop.restartWithHost(
        destination
          ? destination.editing &&
            isHostRename(destination.origin, destination.editing)
            ? {
                kind: "rename",
                origin: destination.editing,
                name: destination.name,
              }
            : {
                kind: "external",
                ...destination,
                origin: destination.origin.trim(),
                code,
                replace: code ? result.replacement?.fingerprint : undefined,
                allowStop,
              }
          : { kind: "local" },
      );
      if (next.hosts) setHosts(next.hosts);
      if (next.connected && desktop.hostMode === "setup")
        window.location.reload();
      if (next.cancelled || next.hosts || next.connected) dismiss();
      else setResult(next);
    } catch (cause) {
      setResult({ message: desktopErrorMessage(cause) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  function cancel() {
    if (!busy) dismiss();
    else
      void desktop
        .restartWithHost({ kind: "cancel" })
        .catch((cause) => setResult({ message: desktopErrorMessage(cause) }));
  }

  async function forget(host: SavedHost) {
    setError("");
    try {
      const next = await desktop.restartWithHost({
        kind: "forget",
        origin: host.origin,
      });
      if (next.hosts) setHosts(next.hosts);
      if (desktop.hostMode === "setup" && next.hosts) window.location.reload();
    } catch (cause) {
      setError(desktopErrorMessage(cause));
    }
  }

  const pending = busy && (
    <div className="flex flex-wrap items-center justify-center gap-3 text-muted-foreground text-sm">
      <Spinner className="size-4" />
      <span role="status" className="wrap-anywhere">
        {connection("connectingTo", {
          host: target ? target.origin : t("localHost"),
        })}
      </span>
      {target && (
        <Button variant="ghost" onClick={cancel}>
          {common("cancel")}
        </Button>
      )}
    </div>
  );

  return (
    <Context.Provider
      value={{
        hosts,
        error,
        starting,
        cancellable,
        retry,
        edit: (host) => {
          setResult({});
          setTarget(
            host
              ? { ...host, editing: host.origin }
              : { origin: "", name: "", adding: true },
          );
        },
        connect: (host) => void submit(host ?? null),
        forget: setRemoving,
      }}
    >
      {children}
      {removing && (
        <ConfirmationDialog
          open
          title={t("forgetHost")}
          description={t("forgetHostDescription", { host: removing.origin })}
          cancelLabel={common("cancel")}
          confirmLabel={common("remove")}
          variant="destructive"
          onOpenChange={(open) => {
            if (!open) setRemoving(undefined);
          }}
          onConfirm={() => void forget(removing)}
        />
      )}
      {target !== undefined &&
        (result.confirmStop && !busy ? (
          <ConfirmationDialog
            open
            title={t("stopHostTitle")}
            description={[
              result.workload && t("hostWorkload", result.workload),
              t("interruptHostDescription"),
            ]
              .filter(Boolean)
              .join(". ")}
            cancelLabel={common("cancel")}
            confirmLabel={t("connectHost")}
            variant="destructive"
            onOpenChange={(open) => {
              if (!open && !submitting.current) dismiss();
            }}
            onConfirm={() => void submit(target, undefined, true)}
          />
        ) : (
          <Dialog
            open
            onOpenChange={(open) => {
              if (!open) cancel();
            }}
          >
            <DialogContent className="max-h-[90dvh] overflow-y-auto">
              <DialogTitle className={target ? "sr-only" : undefined}>
                {t("connectHost")}
              </DialogTitle>
              {target &&
              (target.adding ||
                target.editing ||
                result.needsCode ||
                result.replacement) ? (
                <ExternalHostSetup
                  key={result.replacement?.fingerprint}
                  origin={target.origin}
                  name={target.name}
                  editing={target.editing}
                  onNameChange={(name) => setTarget({ ...target, name })}
                  currentOrigin={desktop.externalOrigin ?? ""}
                  result={result}
                  pending={pending}
                  onCancel={cancel}
                  onAddressChange={(origin) => {
                    setTarget({ ...target, origin });
                    setResult({});
                  }}
                  onConnect={(code) => submit(target, code)}
                />
              ) : (
                pending || (
                  <>
                    <p className="wrap-anywhere">
                      {target?.origin || t("localHost")}
                    </p>
                    <FieldError>{result.message}</FieldError>
                    <Button onClick={() => void submit(target)}>
                      {connection("reconnect")}
                    </Button>
                    <Button variant="outline" onClick={dismiss}>
                      {common("close")}
                    </Button>
                  </>
                )
              )}
            </DialogContent>
          </Dialog>
        ))}
    </Context.Provider>
  );
}
