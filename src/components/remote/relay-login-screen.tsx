/**
 * Web client sign-in, device approval (`/device?code=...`), and empty-machine
 * screen when running in a browser connected to `@dream/relay`.
 */
import { Check, Laptop, LogOut, Monitor, ShieldCheck } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import { dismissBootScreen } from "@/lib/boot-screen";
import { useWebRelay, webRelay } from "@/lib/connections/relay-web";

const deviceCodeFromLocation = () => {
  if (typeof window === "undefined") return null;
  if (!window.location.pathname.startsWith("/device")) return null;
  return new URLSearchParams(window.location.search).get("code") ?? "";
};

export const RelayLoginScreen = () => {
  const t = useTranslations("remote");
  const relay = useWebRelay();
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const initialDeviceCode = deviceCodeFromLocation();
  const [deviceCode, setDeviceCode] = useState(initialDeviceCode ?? "");
  const [approvedLabel, setApprovedLabel] = useState<string | null>(null);

  useEffect(dismissBootScreen, []);

  const submitAuth = async (event: FormEvent) => {
    event.preventDefault();
    if (!email.trim() || !password || busy) return;
    setError(null);
    setBusy(true);
    try {
      await webRelay.login({
        email: email.trim(),
        password,
        mode,
        name: mode === "register" ? name.trim() || undefined : undefined,
      });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("signInFailed"));
    } finally {
      setBusy(false);
    }
  };

  const submitDeviceApproval = async (event: FormEvent) => {
    event.preventDefault();
    if (!deviceCode.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      const result = await webRelay.approveDeviceCode(deviceCode.trim());
      setApprovedLabel(result.label);
    } catch (failure) {
      setError(
        failure instanceof Error ? failure.message : t("deviceApproveFailed"),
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

  // Signed in on `/device?code=...`: approve headless `dream-host login`.
  if (relay.phase === "signed_in" && initialDeviceCode !== null) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-50 px-4 text-foreground dark:bg-surface-900">
        <div className="flex w-full max-w-sm flex-col gap-5 rounded-xl border bg-background p-6 shadow-sm">
          <div className="flex flex-col items-center gap-2 text-center">
            <div className="flex size-10 items-center justify-center rounded-full bg-muted">
              {approvedLabel ? (
                <Check className="size-5 text-emerald-500" />
              ) : (
                <Laptop className="size-5" />
              )}
            </div>
            <h1 className="font-semibold text-lg">
              {approvedLabel
                ? t("deviceApprovedTitle")
                : t("deviceApproveTitle")}
            </h1>
            <p className="text-muted-foreground text-sm">
              {approvedLabel
                ? t("deviceApprovedHint", { name: approvedLabel })
                : t("deviceApproveHint")}
            </p>
          </div>
          {approvedLabel ? (
            <Button onClick={() => window.location.replace("/")} type="button">
              {t("openMachines")}
            </Button>
          ) : (
            <form className="grid gap-3" onSubmit={submitDeviceApproval}>
              <div className="grid gap-1.5">
                <Label htmlFor="device-code">{t("deviceCodeLabel")}</Label>
                <Input
                  autoCapitalize="characters"
                  className="text-center font-mono text-base tracking-widest"
                  id="device-code"
                  onChange={(e) => setDeviceCode(e.target.value)}
                  placeholder="ABC-DEF"
                  value={deviceCode}
                />
              </div>
              {error ? (
                <p className="text-destructive text-sm" role="alert">
                  {error}
                </p>
              ) : null}
              <Button disabled={busy || !deviceCode.trim()} type="submit">
                {busy ? <Spinner className="size-4" /> : t("approveDevice")}
              </Button>
            </form>
          )}
        </div>
      </div>
    );
  }

  // Signed in, but no machine is online yet.
  if (relay.phase === "signed_in") {
    return (
      <div className="flex min-h-screen items-center justify-center bg-surface-50 px-4 text-foreground dark:bg-surface-900">
        <div className="flex w-full max-w-md flex-col gap-5 rounded-xl border bg-background p-6 shadow-sm">
          <div className="flex items-start justify-between gap-3">
            <div className="space-y-1">
              <h1 className="font-semibold text-lg">{t("yourMachines")}</h1>
              <p className="text-muted-foreground text-sm">
                {relay.user?.email}
              </p>
            </div>
            <Button
              onClick={() => void webRelay.logout()}
              size="sm"
              type="button"
              variant="ghost"
            >
              <LogOut className="size-4" />
              {t("signOut")}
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

  return (
    <div className="flex min-h-screen items-center justify-center bg-surface-50 px-4 text-foreground dark:bg-surface-900">
      <div className="flex w-full max-w-sm flex-col gap-5 rounded-xl border bg-background p-6 shadow-sm">
        <div className="flex flex-col items-center gap-2 text-center">
          <div className="flex size-10 items-center justify-center rounded-full bg-muted">
            <ShieldCheck className="size-5" />
          </div>
          <h1 className="font-semibold text-lg">
            {mode === "login" ? t("signInTitle") : t("createAccountTitle")}
          </h1>
          <p className="text-muted-foreground text-sm">{t("relayE2eeHint")}</p>
        </div>

        <form className="grid gap-3" onSubmit={submitAuth}>
          {mode === "register" ? (
            <div className="grid gap-1.5">
              <Label htmlFor="relay-name">{t("nameLabel")}</Label>
              <Input
                autoComplete="name"
                id="relay-name"
                onChange={(e) => setName(e.target.value)}
                placeholder="Alex"
                value={name}
              />
            </div>
          ) : null}
          <div className="grid gap-1.5">
            <Label htmlFor="relay-email">{t("emailLabel")}</Label>
            <Input
              autoComplete="email"
              id="relay-email"
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
              type="email"
              value={email}
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="relay-password">{t("passwordLabel")}</Label>
            <Input
              autoComplete={
                mode === "login" ? "current-password" : "new-password"
              }
              id="relay-password"
              onChange={(e) => setPassword(e.target.value)}
              type="password"
              value={password}
            />
          </div>
          {error ? (
            <p className="text-destructive text-sm" role="alert">
              {error}
            </p>
          ) : null}
          <Button
            disabled={busy || !email.trim() || password.length < 1}
            type="submit"
          >
            {busy ? (
              <>
                <Spinner className="size-4" />
                {t("signingIn")}
              </>
            ) : mode === "login" ? (
              t("signIn")
            ) : (
              t("createAccount")
            )}
          </Button>
        </form>

        <button
          className="text-center text-muted-foreground text-xs hover:text-foreground"
          onClick={() => {
            setError(null);
            setMode(mode === "login" ? "register" : "login");
          }}
          type="button"
        >
          {mode === "login" ? t("switchToRegister") : t("switchToLogin")}
        </button>
      </div>
    </div>
  );
};
