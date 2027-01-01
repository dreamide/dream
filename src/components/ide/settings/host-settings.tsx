import { Radio } from "@base-ui/react/radio";
import { CircleCheck, Globe, Monitor } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { dismissBootScreen } from "@/lib/boot-screen";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";

import type { HostConnectionResult } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import { LocalHostControls } from "./local-host-controls";

const HOST_MODES = ["local", "external"] as const;
type HostMode = (typeof HOST_MODES)[number];

const HostError = ({ message }: { message: string }) =>
  message ? (
    <p role="alert" className="text-destructive text-sm wrap-anywhere">
      {message}
    </p>
  ) : null;

export function HostSettings() {
  const desktop = getDesktopApi();
  const t = useTranslations("settings");
  const idPrefix = useId();
  const currentOrigin = desktop?.externalOrigin ?? "";
  const currentMode: HostMode = currentOrigin ? "external" : "local";
  const [mode, setMode] = useState<HostMode>(currentMode);
  const [origin, setOrigin] = useState(currentOrigin);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const setup = desktop?.hostMode === "setup";
  const [code, setCode] = useState("");
  const home = useConnectionState();
  const [result, setResult] = useState<HostConnectionResult>(() =>
    currentOrigin && home.status === "unauthorized"
      ? { needsCode: true, message: home.error ?? "" }
      : {},
  );
  const submitting = useRef(false);
  useEffect(
    () => () => {
      if (!submitting.current) return;
      submitting.current = false;
      void desktop?.restartWithHost({ kind: "cancel" }).catch(() => {});
    },
    [desktop],
  );
  const [trusted, setTrusted] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const allowStop = useRef(false);
  const common = useTranslations("common");
  const connection = useTranslations("hostConnection");
  const reset = () => {
    setError("");
    setCode("");
    setTrusted(false);
    setResult({});
  };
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
          setError(desktopErrorMessage(cause));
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
  const switching = mode !== currentMode;
  const changed =
    switching || (mode === "external" && address !== currentOrigin);
  const headingId = `${idPrefix}-heading`;

  return (
    <div className="max-w-3xl space-y-6">
      <div className="space-y-3">
        <h3 className="font-medium text-base" id={headingId}>
          {t("host")}
        </h3>
        <RadioGroup
          aria-labelledby={headingId}
          className="grid-cols-2"
          disabled={busy}
          value={mode}
          onValueChange={(value) => {
            setMode(value as HostMode);
            reset();
          }}
        >
          {HOST_MODES.map((option) => {
            const isExternal = option === "external";
            const Icon = isExternal ? Globe : Monitor;
            const titleId = `${idPrefix}-${option}-title`;
            const descriptionId = `${idPrefix}-${option}-description`;
            return (
              <Radio.Root
                aria-describedby={descriptionId}
                aria-labelledby={titleId}
                className="group relative flex cursor-pointer flex-col gap-4 rounded-xl border border-surface-300 bg-white p-5 text-start outline-none transition-colors data-unchecked:hover:border-surface-500 focus-visible:ring-3 focus-visible:ring-surface-400 data-checked:border-primary data-checked:ring-1 data-checked:ring-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 dark:border-surface-700 dark:bg-surface-950 dark:data-checked:border-primary dark:focus-visible:ring-surface-500 dark:data-unchecked:hover:border-surface-500"
                key={option}
                value={option}
              >
                <Icon
                  aria-hidden
                  className="size-6 text-muted-foreground group-data-checked:text-primary"
                />
                <CircleCheck
                  aria-hidden
                  className="invisible absolute end-4 top-4 size-5 text-primary group-data-checked:visible"
                />
                <span className="space-y-1">
                  <span className="block font-medium" id={titleId}>
                    {isExternal ? t("externalHost") : t("localHost")}
                  </span>
                  <span
                    className="block text-muted-foreground text-sm"
                    id={descriptionId}
                  >
                    {isExternal ? t("connectHost") : t("useComputer")}
                  </span>
                </span>
              </Radio.Root>
            );
          })}
        </RadioGroup>
      </div>

      {setup || changed || mode === "external" ? (
        <form
          ref={form}
          noValidate
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (busy || submitting.current) return;
            submitting.current = true;
            setError("");
            setBusy(true);
            try {
              const confirmed = allowStop.current;
              allowStop.current = false;
              const next = await desktop.restartWithHost(
                mode === "external"
                  ? {
                      kind: "external",
                      allowStop: confirmed,
                      origin: address,
                      code,
                      replace: trusted
                        ? result.replacement?.fingerprint
                        : undefined,
                    }
                  : { kind: "local" },
              );
              if (!submitting.current || next.cancelled) return;
              setCode("");
              setTrusted(false);
              if (setup && next.connected) window.location.reload();
              else setResult(next);
            } catch (cause) {
              if (submitting.current) setError(desktopErrorMessage(cause));
            } finally {
              if (submitting.current) setBusy(false);
              submitting.current = false;
            }
          }}
        >
          {mode === "external" && (
            <>
              <div className="space-y-2">
                <label
                  className="font-medium text-sm"
                  htmlFor={`${idPrefix}-address`}
                >
                  {t("hostAddress")}
                </label>
                <Input
                  disabled={busy}
                  id={`${idPrefix}-address`}
                  onChange={(event) => {
                    reset();
                    setOrigin(event.target.value);
                  }}
                  placeholder="https://dream.example.com"
                  type="url"
                  value={origin}
                />
              </div>
              {result.replacement && (
                <div className="space-y-2 rounded-lg border p-3 text-sm">
                  <code className="block select-text wrap-anywhere">
                    {result.replacement.hostId} ·{" "}
                    {result.replacement.fingerprint}
                  </code>
                  <label
                    htmlFor={`${idPrefix}-trust`}
                    className="flex items-start gap-2"
                  >
                    <Checkbox
                      id={`${idPrefix}-trust`}
                      checked={trusted}
                      disabled={busy}
                      onCheckedChange={setTrusted}
                    />
                    {t("hostTrust")}
                  </label>
                </div>
              )}
              {(result.needsCode || result.replacement) && (
                <div className="space-y-2 text-sm">
                  <label className="font-medium" htmlFor={`${idPrefix}-code`}>
                    {t("hostPairCode")}
                  </label>
                  <p className="text-muted-foreground">{t("hostPairHelp")}</p>
                  <div className="space-y-1 rounded-md bg-muted p-3 font-mono text-xs select-text">
                    <p>dream-host pair</p>
                    <p>dream-host pair --scopes view,operate,manage</p>
                  </div>
                  <Input
                    id={`${idPrefix}-code`}
                    autoComplete="off"
                    disabled={busy}
                    type="password"
                    value={code}
                    onChange={(event) => setCode(event.target.value)}
                  />
                </div>
              )}
            </>
          )}
          <HostError message={error || result.message || ""} />
          <div className="flex flex-wrap items-center justify-end gap-3">
            {busy && (
              <>
                <Spinner className="size-4" />
                <span role="status" className="text-sm text-muted-foreground">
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
                        .catch((cause) => setError(desktopErrorMessage(cause)))
                    }
                  >
                    {common("cancel")}
                  </Button>
                )}
              </>
            )}
            <Button
              type="submit"
              variant="accent"
              disabled={
                busy ||
                (mode === "external" &&
                  (!address ||
                    (Boolean(result.replacement) && !trusted) ||
                    (Boolean(result.needsCode || result.replacement) &&
                      !code.trim())))
              }
            >
              {mode === "local" && switching
                ? t("useComputer")
                : changed || result.needsCode || result.replacement
                  ? t("connectHost")
                  : connection("reconnect")}
            </Button>
          </div>
        </form>
      ) : null}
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
            allowStop.current = true;
            setResult({});
            form.current?.requestSubmit();
          }}
        />
      )}
      {desktop.hostMode !== "in-process" && (
        <LocalHostControls desktop={desktop} />
      )}
    </div>
  );
}
