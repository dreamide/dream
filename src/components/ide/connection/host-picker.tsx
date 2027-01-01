import { HOST_VIEW_EVENTS } from "@dream/desktop-shared/desktop-channels.js";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { AppLoadingScreen } from "@/components/dream-loading-screen";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import {
  resumeAttachment,
  suspendAttachment,
  workspaceSignal,
} from "@/lib/api-session";
import { dismissBootScreen } from "@/lib/boot-screen";
import { connectionRecovery } from "@/lib/connections/runtime";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import { useUiStore } from "@/lib/ui-store";
import type {
  DesktopApi,
  HostConnectionResult,
  HostDestination,
  SavedHost,
} from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { resumeApplication } from "../ide-store";
import {
  ExternalHostSetup,
  isHostRename,
} from "../settings/external-host-setup";
import {
  afterPaint,
  waitForLocaleApplied,
  waitForWorkspaceReady,
} from "../workspace-readiness";

type HostPicker = {
  hosts: SavedHost[];
  hostsReady: boolean;
  setupOrigin?: string | null;
  starting: boolean;
  cancellable: boolean;
  retry?: HostDestination;
  error?: string;
  edit: (host?: SavedHost) => void;
  connect: (host?: HostDestination) => void;
  setEnabled: (host: SavedHost, enabled: boolean) => void;
  forget: (host: SavedHost) => void;
};

const Context = createContext<HostPicker | null>(null);
export const useHostPicker = () => useContext(Context);
export const hostLabel = (host: HostDestination) =>
  host.name || new URL(host.origin).host;

const switchHostLabel = (
  destination: HostDestination | null,
  localLabel: string,
) => {
  if (!destination) return localLabel;
  if (destination.name) return destination.name;
  try {
    return new URL(destination.origin).host;
  } catch {
    return destination.origin || localLabel;
  }
};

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
  const { setTheme } = useTheme();
  const common = useTranslations("common");
  const connection = useTranslations("hostConnection");
  const [hosts, setHosts] = useState<SavedHost[]>([]);
  const [hostsReady, setHostsReady] = useState(false);
  const [setupOrigin, setSetupOrigin] = useState(desktop.externalOrigin);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(desktop.hostMode === "setup");
  const [cancellable, setCancellable] = useState(false);
  const [retry, setRetry] = useState<HostDestination>();
  const [removing, setRemoving] = useState<SavedHost>();
  // undefined closes the dialog, null is Local.
  const [target, setTarget] = useState<HostDestination | null>();
  // Tracks the destination while switching or waiting for the next view to reveal.
  const [switchingTo, setSwitchingTo] = useState<HostDestination | null>();
  const [handingOff, setHandingOff] = useState(false);
  const [result, setResult] = useState<HostConnectionResult>({});
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const resumeGeneration = useRef(0);

  useEffect(() => {
    let live = true;
    const setup = desktop.hostMode === "setup";
    const timer = setup
      ? window.setTimeout(dismissBootScreen, 1200)
      : undefined;
    async function initialize() {
      let switched = false;
      try {
        const list = await desktop.restartWithHost({ kind: "list" });
        if (!live) return;
        const entries = list.hosts ?? [];
        setHosts(entries);
        setHostsReady(true);
        if (!setup) return;
        setCancellable(Boolean(list.cancellable));
        const next = await desktop.restartWithHost({ kind: "startup" });
        if (!live) return;
        switched = Boolean(next.switched || next.connected);
        if (switched) return;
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
        if (live) setHostsReady(true);
        if (live && setup && !switched) {
          setStarting(false);
          dismissBootScreen();
          void afterPaint().then(() => {
            if (live)
              void desktop.restartWithHost({ kind: "ready" }).catch(() => {});
          });
        }
      }
    }
    void initialize();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [desktop]);

  useEffect(() => {
    function suspend() {
      resumeGeneration.current += 1;
      setHandingOff(true);
      document.body.inert = true;
      connectionRecovery.pause();
      suspendAttachment();
    }
    async function resume() {
      const generation = ++resumeGeneration.current;
      try {
        const next = await desktop.restartWithHost({ kind: "resume" });
        if (resumeGeneration.current !== generation) return;
        if (!next.apiSessionToken) throw new Error("Workspace unavailable.");
        resumeAttachment(next.apiSessionToken);
        const signal = workspaceSignal();
        if (next.application) resumeApplication(next.application);
        if (next.themePreferences) {
          setTheme(next.themePreferences.theme);
          await useUiStore.getState().hydrateUi(next.themePreferences);
        }
        setHosts(next.hosts ?? []);
        setHostsReady(true);
        setTarget(undefined);
        setResult({});
        setBusy(false);
        await Promise.all([
          waitForLocaleApplied(next.application?.settings?.locale),
          connectionRecovery.reactivate(),
        ]);
        if (resumeGeneration.current !== generation || signal.aborted) return;
        await waitForWorkspaceReady({ refreshHostSettings: true });
        if (resumeGeneration.current !== generation || signal.aborted) return;
        document.body.inert = false;
        setHandingOff(false);
        setSwitchingTo(undefined);
        await afterPaint();
        if (resumeGeneration.current !== generation || signal.aborted) return;
        await desktop.restartWithHost({ kind: "ready" });
      } catch (cause) {
        if (resumeGeneration.current !== generation) return;
        document.body.inert = false;
        setHandingOff(false);
        setSwitchingTo(undefined);
        setError(desktopErrorMessage(cause));
        await afterPaint();
        void desktop.restartWithHost({ kind: "ready" }).catch(() => {});
      }
    }
    window.addEventListener(HOST_VIEW_EVENTS.suspend, suspend);
    window.addEventListener(HOST_VIEW_EVENTS.resume, resume);
    return () => {
      window.removeEventListener(HOST_VIEW_EVENTS.suspend, suspend);
      window.removeEventListener(HOST_VIEW_EVENTS.resume, resume);
    };
  }, [desktop, setTheme]);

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
    const renameOrigin =
      destination?.editing &&
      isHostRename(destination.origin, destination.editing)
        ? destination.editing
        : undefined;
    if (!renameOrigin) setSwitchingTo(destination);
    setBusy(true);
    setError("");
    try {
      const next = await desktop.restartWithHost(
        destination
          ? renameOrigin
            ? {
                kind: "rename",
                origin: renameOrigin,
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
      if (next.switched) {
        setHandingOff(true);
        dismiss();
      } else if (next.cancelled || next.hosts || next.connected) {
        setSwitchingTo(undefined);
        dismiss();
      } else {
        setSwitchingTo(undefined);
        setTarget(destination);
        setResult(next);
      }
    } catch (cause) {
      setSwitchingTo(undefined);
      setTarget(destination);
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

  async function setEnabled(host: SavedHost, enabled: boolean) {
    setError("");
    try {
      const next = await desktop.restartWithHost({
        kind: "visibility",
        origin: host.origin,
        enabled,
      });
      if (next.hosts) setHosts(next.hosts);
    } catch (cause) {
      setError(desktopErrorMessage(cause));
    }
  }

  async function forget(host: SavedHost) {
    setError("");
    try {
      const next = await desktop.restartWithHost({
        kind: "forget",
        origin: host.origin,
      });
      if (next.hosts) setHosts(next.hosts);
      if (desktop.hostMode === "setup") {
        setSetupOrigin(next.origin);
        if (retry?.editing === host.origin) setRetry(undefined);
      }
    } catch (cause) {
      setError(desktopErrorMessage(cause));
    }
  }

  const inSetupForm = Boolean(
    target &&
      (target.adding ||
        target.editing ||
        result.needsCode ||
        result.replacement),
  );
  const showHandoffScreen =
    handingOff || (busy && !inSetupForm && switchingTo !== undefined);
  const handoffStatus =
    switchingTo !== undefined
      ? connection("connectingTo", {
          host: switchHostLabel(switchingTo, t("localHost")),
        })
      : undefined;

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
        hostsReady,
        setupOrigin,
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
        setEnabled,
        forget: setRemoving,
      }}
    >
      {children}
      {showHandoffScreen && (
        <AppLoadingScreen
          action={
            !handingOff && switchingTo ? (
              <Button variant="ghost" onClick={cancel}>
                {common("cancel")}
              </Button>
            ) : undefined
          }
          className="z-[70]"
          status={handoffStatus}
        />
      )}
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
      {!showHandoffScreen &&
        target !== undefined &&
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
              {target && inSetupForm ? (
                <ExternalHostSetup
                  key={result.replacement?.fingerprint}
                  origin={target.origin}
                  name={target.name}
                  editing={target.editing}
                  onNameChange={(name) => setTarget({ ...target, name })}
                  currentOrigin={setupOrigin ?? ""}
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
