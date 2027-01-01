import { Globe, Monitor } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { dismissBootScreen } from "@/lib/boot-screen";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import type { HostConnectionResult } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { ExternalHostSetup } from "./external-host-setup";
import { LocalHostControls } from "./local-host-controls";
import { SettingsControlRow, SettingsGroup } from "./settings-shared";

export function HostSettings() {
  const desktop = getDesktopApi();
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const connection = useTranslations("hostConnection");
  const headingId = useId();
  const currentOrigin = desktop?.externalOrigin ?? "";
  const setup = desktop?.hostMode === "setup";
  const [mode, setMode] = useState(currentOrigin ? "external" : "local");
  const [origin, setOrigin] = useState(currentOrigin);
  const [changingHost, setChangingHost] = useState(false);
  const home = useConnectionState();
  const [result, setResult] = useState<HostConnectionResult>(() =>
    currentOrigin && home.status === "unauthorized"
      ? { needsCode: true, message: home.error ?? "" }
      : {},
  );
  const [busy, setBusy] = useState(setup);
  const submitting = useRef(false);

  useEffect(
    () => () => {
      if (!submitting.current) return;
      submitting.current = false;
      void desktop?.restartWithHost({ kind: "cancel" }).catch(() => {});
    },
    [desktop],
  );

  useEffect(() => {
    if (!setup || !desktop) return;
    let live = true;
    // Fast successful launches stay on the splash. Slow or failed launches
    // expose recovery and window controls without waiting for a timeout.
    const timer = window.setTimeout(dismissBootScreen, 1200);
    setBusy(true);
    void desktop
      .restartWithHost({ kind: "startup" })
      .then((next) => {
        if (!live) return;
        if (next.connected) window.location.reload();
        else {
          setResult(next);
          dismissBootScreen();
        }
      })
      .catch((cause) => {
        if (live) {
          setResult({ message: desktopErrorMessage(cause) });
          dismissBootScreen();
        }
      })
      .finally(() => {
        window.clearTimeout(timer);
        if (live) setBusy(false);
      });
    return () => {
      window.clearTimeout(timer);
      live = false;
    };
  }, [desktop, setup]);

  if (!desktop) return null;

  const address = origin.trim();
  const connected = currentOrigin && !setup && home.status === "ready";
  async function connect(code?: string, allowStop = false) {
    if (!desktop || busy || submitting.current) return;
    submitting.current = true;
    setBusy(true);
    try {
      const next = await desktop.restartWithHost(
        mode === "external"
          ? {
              kind: "external",
              origin: address,
              code,
              replace: code ? result.replacement?.fingerprint : undefined,
              allowStop,
            }
          : { kind: "local" },
      );
      if (!submitting.current) return;
      if (setup && next.connected) window.location.reload();
      else setResult(next.cancelled ? {} : next);
    } catch (cause) {
      if (submitting.current)
        setResult({ message: desktopErrorMessage(cause) });
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  const pending = busy && (
    <div className="flex flex-wrap items-center justify-center gap-3 text-muted-foreground text-sm">
      <Spinner className="size-4" />
      <span role="status" className="wrap-anywhere">
        {connection("connectingTo", {
          host: mode === "local" ? t("localHost") : address,
        })}
      </span>
      {mode === "external" && (
        <Button
          type="button"
          variant="ghost"
          onClick={() =>
            void desktop
              .restartWithHost({ kind: "cancel" })
              .catch((cause) =>
                setResult({ message: desktopErrorMessage(cause) }),
              )
          }
        >
          {common("cancel")}
        </Button>
      )}
    </div>
  );

  return (
    <div className="max-w-3xl">
      <Tabs
        className="gap-5"
        value={mode}
        onValueChange={(value) => {
          if (busy) return;
          setMode(value);
          setChangingHost(false);
          setOrigin(currentOrigin);
          setResult({});
        }}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-medium text-base" id={headingId}>
            {t("host")}
          </h3>
          <TabsList aria-labelledby={headingId}>
            <TabsTrigger disabled={busy} value="local">
              <Monitor />
              {t("localHost")}
            </TabsTrigger>
            <TabsTrigger disabled={busy} value="external">
              <Globe />
              {t("externalHost")}
            </TabsTrigger>
          </TabsList>
        </div>
        <TabsContent value="local" className="space-y-4">
          {desktop.hostMode === "in-process" ? (
            <p className="text-muted-foreground">{t("hostOnThisComputer")}</p>
          ) : (
            <LocalHostControls desktop={desktop} />
          )}
          <FieldError>{result.message}</FieldError>
          {pending ||
            ((setup || currentOrigin) && (
              <div className="flex justify-end">
                <Button type="button" onClick={() => void connect()}>
                  {currentOrigin ? t("useComputer") : connection("reconnect")}
                </Button>
              </div>
            ))}
        </TabsContent>
        <TabsContent value="external">
          {connected &&
          !changingHost &&
          !result.needsCode &&
          !result.replacement ? (
            <SettingsGroup>
              <SettingsControlRow
                label={t("hostConnected")}
                description={
                  <span className="select-text wrap-anywhere">
                    {currentOrigin}
                  </span>
                }
                controlClassName="gap-2 @2xl:w-auto"
              >
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => {
                    setOrigin("");
                    setResult({});
                    setChangingHost(true);
                  }}
                >
                  {t("hostChange")}
                </Button>
              </SettingsControlRow>
            </SettingsGroup>
          ) : (
            <ExternalHostSetup
              key={result.replacement?.fingerprint}
              origin={origin}
              currentOrigin={currentOrigin}
              result={result}
              pending={pending}
              onCancel={
                changingHost
                  ? () => {
                      setOrigin(currentOrigin);
                      setChangingHost(false);
                      setResult({});
                    }
                  : undefined
              }
              onAddressChange={(value) => {
                setOrigin(value);
                setResult({});
              }}
              onConnect={connect}
            />
          )}
        </TabsContent>
      </Tabs>
      {result.confirmStop && (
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
            if (!open) setResult({});
          }}
          onConfirm={() => {
            setResult({});
            void connect(undefined, true);
          }}
        />
      )}
    </div>
  );
}
