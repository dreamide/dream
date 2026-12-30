import { Radio } from "@base-ui/react/radio";
import { CircleCheck, Globe, Monitor } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import { cn } from "@/lib/utils";
import type { DesktopApi, LocalHostAction, LocalHostStatus } from "@/types/ide";
import { ConfirmationDialog } from "../confirmation-dialog";
import {
  SettingsControlRow,
  SettingsGroup,
  SettingsSwitchRow,
} from "./settings-shared";

const HOST_MODES = ["local", "external"] as const;
type HostMode = (typeof HOST_MODES)[number];

const HostError = ({ message }: { message: string }) =>
  message ? (
    <p role="alert" className="text-destructive text-sm wrap-anywhere">
      {message}
    </p>
  ) : null;

/** The Host this desktop runs: its state, lifecycle and automatic startup. */
function LocalHostControls({ desktop }: { desktop: DesktopApi }) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const [status, setStatus] = useState<LocalHostStatus | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<"stop" | "restart" | null>(null);
  // Only the latest request may update the status.
  const latest = useRef(0);

  const update = useCallback(async (request: Promise<LocalHostStatus>) => {
    latest.current += 1;
    const id = latest.current;
    try {
      const next = await request;
      if (id !== latest.current) return;
      setStatus(next);
      setError("");
    } catch (error) {
      if (id === latest.current) setError(desktopErrorMessage(error));
    }
  }, []);

  useEffect(() => {
    if (busy) return;
    const refresh = () => void update(desktop.getLocalHostStatus());
    refresh();
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, [busy, desktop, update]);

  const run = async (action: LocalHostAction, value?: boolean) => {
    setBusy(true);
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
    return error ? (
      <HostError message={error} />
    ) : (
      <Spinner className="size-5 text-muted-foreground" />
    );
  }

  const details = status.running
    ? [status.version && `v${status.version}`, `PID ${status.pid}`]
        .filter(Boolean)
        .join(" · ")
    : null;

  return (
    <div className="space-y-3">
      <SettingsGroup>
        <SettingsControlRow
          controlClassName="flex-wrap gap-2 @2xl:w-auto"
          label={t("hostOnThisComputer")}
          description={
            <>
              <span className="flex items-center gap-2">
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
                  {status.running ? t("hostRunning") : t("hostStopped")}
                </span>
                {details ? <span className="text-xs">{details}</span> : null}
              </span>
              {status.running && status.external ? (
                <p>{t("hostManagedElsewhere")}</p>
              ) : null}
              {status.running && status.problem ? (
                <p>{status.problem}</p>
              ) : null}
            </>
          }
        >
          {!status.running ? (
            <Button
              disabled={busy}
              onClick={() => void run("start")}
              type="button"
            >
              {t("startHost")}
            </Button>
          ) : status.external ? null : (
            <>
              <Button
                disabled={busy}
                onClick={() => void run("logs")}
                type="button"
                variant="ghost"
              >
                {t("showHostLog")}
              </Button>
              <Button
                disabled={busy}
                onClick={() => setConfirming("restart")}
                type="button"
                variant="outline"
              >
                {t("restartHost")}
              </Button>
              <Button
                disabled={busy}
                onClick={() => setConfirming("stop")}
                type="button"
                variant="outline"
              >
                {t("stopHost")}
              </Button>
            </>
          )}
        </SettingsControlRow>
        <SettingsSwitchRow
          checked={status.automatic}
          description={t("startHostAutomaticallyDescription")}
          label={t("startHostAutomatically")}
          onCheckedChange={(checked) => {
            if (!busy) void run("automatic", checked);
          }}
        />
      </SettingsGroup>
      <HostError message={error} />
      {confirming ? (
        <ConfirmationDialog
          cancelLabel={common("cancel")}
          confirmLabel={
            confirming === "stop" ? t("stopHost") : t("restartHost")
          }
          description={t("interruptHostDescription")}
          onConfirm={() => {
            setConfirming(null);
            void run(confirming);
          }}
          onOpenChange={(open) => {
            if (!open) setConfirming(null);
          }}
          open
          title={
            confirming === "stop" ? t("stopHostTitle") : t("restartHostTitle")
          }
          variant="destructive"
        />
      ) : null}
    </div>
  );
}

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
            setError("");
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
                className="group relative flex cursor-pointer flex-col gap-4 rounded-xl border border-surface-300 bg-white p-5 text-start outline-none transition-colors hover:border-surface-500 focus-visible:ring-3 focus-visible:ring-surface-400 data-checked:border-primary data-checked:ring-1 data-checked:ring-primary data-disabled:cursor-not-allowed data-disabled:opacity-50 dark:border-surface-700 dark:bg-surface-950 dark:data-checked:border-primary dark:focus-visible:ring-surface-500 dark:hover:border-surface-500"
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

      {mode === "local" && !switching ? (
        <LocalHostControls desktop={desktop} />
      ) : (
        <form
          noValidate
          className="space-y-4"
          onSubmit={async (event) => {
            event.preventDefault();
            if (!changed) return;
            setError("");
            setBusy(true);
            try {
              await desktop.restartWithHost(
                mode === "external"
                  ? { kind: "external", origin: address }
                  : { kind: "local" },
              );
            } catch (error) {
              setError(desktopErrorMessage(error));
            } finally {
              setBusy(false);
            }
          }}
        >
          {mode === "external" ? (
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
                onChange={(event) => setOrigin(event.target.value)}
                placeholder="https://dream.example.com"
                type="url"
                value={origin}
              />
            </div>
          ) : null}
          <HostError message={error} />
          {changed ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-muted-foreground text-sm">
                {t("switchHostNotice")}
              </p>
              <Button
                disabled={busy || (mode === "external" && !address)}
                type="submit"
              >
                {t("restartHostChoice")}
              </Button>
            </div>
          ) : null}
        </form>
      )}
    </div>
  );
}
