/**
 * Browser relay unlock screen and host picker when running in a browser
 * served by a personal `@dream/relay` instance.
 */
import { Lock, Monitor, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import { dismissBootScreen } from "@/lib/boot-screen";
import { useWebRelay, webRelay } from "@/lib/connections/relay-web";

export const RelayUnlockScreen = () => {
  const t = useTranslations("remote");
  const relay = useWebRelay();
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(dismissBootScreen, []);

  const submitUnlock = async (event: FormEvent) => {
    event.preventDefault();
    if (!apiKey.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      await webRelay.unlock(apiKey);
      setApiKey("");
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : t("relayUnlockFailed"),
      );
    } finally {
      setBusy(false);
    }
  };

  if (relay.phase === "checking") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-50 text-foreground dark:bg-surface-900">
        <Spinner className="size-5" />
      </div>
    );
  }

  // Unlocked, waiting for an online host to be selected.
  if (relay.phase === "unlocked") {
    const relayOrigin =
      typeof window !== "undefined" ? window.location.origin : "";
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-50 px-4 text-foreground dark:bg-surface-900">
        <div className="flex w-full max-w-md flex-col gap-5 rounded-xl border bg-background p-6 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <h1 className="font-semibold text-lg">{t("relayHostsTitle")}</h1>
              {relayOrigin ? (
                <p className="truncate font-mono text-muted-foreground text-xs">
                  {relayOrigin}
                </p>
              ) : null}
            </div>
            <Button
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void webRelay
                  .lock()
                  .catch(() => {})
                  .finally(() => setBusy(false));
              }}
              size="sm"
              type="button"
              variant="ghost"
            >
              <Lock className="size-3.5" />
              {t("relayLockAction")}
            </Button>
          </div>

          {relay.machines.length === 0 ? (
            <div className="space-y-2 rounded-lg border border-dashed p-4 text-sm">
              <p className="font-medium">{t("noMachinesYet")}</p>
              <p className="text-muted-foreground">{t("noMachinesHint")}</p>
            </div>
          ) : (
            <div className="divide-y rounded-lg border">
              {relay.machines.map((machine) => (
                <button
                  className="flex w-full items-center gap-3 px-3.5 py-3 text-left transition-colors hover:bg-muted/50 disabled:opacity-60"
                  disabled={!machine.online}
                  key={machine.id}
                  onClick={() => webRelay.selectMachine(machine.id)}
                  type="button"
                >
                  <Monitor className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium text-sm">
                      {machine.name}
                    </span>
                    <span className="block text-muted-foreground text-xs">
                      {machine.online
                        ? t("machineOnline")
                        : t("machineOffline")}
                    </span>
                  </span>
                  <StatusDot
                    color={machine.online ? "green" : "neutral"}
                    pulse={false}
                  />
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  const displayedError = error ?? relay.error;

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-50 px-4 text-foreground dark:bg-surface-900">
      <div className="flex w-full max-w-sm flex-col gap-5 rounded-xl border bg-background p-6 shadow-sm">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-muted">
            <ShieldCheck className="size-5" />
          </div>
          <h1 className="font-semibold text-lg">{t("relayUnlockTitle")}</h1>
          <p className="text-muted-foreground text-sm">
            {t("relayUnlockHint")}
          </p>
        </div>

        <form className="grid gap-3" onSubmit={submitUnlock}>
          <div className="grid gap-1.5">
            <Label htmlFor="relay-api-key">{t("relayKeyLabel")}</Label>
            <Input
              autoComplete="current-password"
              autoFocus
              className="font-mono text-xs"
              disabled={busy}
              id="relay-api-key"
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={t("relayKeyPlaceholder")}
              spellCheck={false}
              type="password"
              value={apiKey}
            />
          </div>
          {displayedError ? (
            <p
              className="select-text break-words text-destructive text-sm"
              role="alert"
            >
              {displayedError}
            </p>
          ) : null}
          <Button disabled={busy || !apiKey.trim()} type="submit">
            {busy ? (
              <>
                <Spinner className="size-3.5" />
                {t("relayUnlocking")}
              </>
            ) : (
              t("relayUnlockAction")
            )}
          </Button>
        </form>
      </div>
    </div>
  );
};
