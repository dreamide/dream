import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";

export function HostSettings() {
  const desktop = getDesktopApi();
  const t = useTranslations("settings");
  const [external, setExternal] = useState(Boolean(desktop?.externalOrigin));
  const [origin, setOrigin] = useState(desktop?.externalOrigin ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!desktop) return null;
  const changed = external
    ? Boolean(origin.trim())
    : Boolean(desktop.externalOrigin);
  return (
    <form
      noValidate
      className="max-w-xl space-y-5"
      onSubmit={async (event) => {
        event.preventDefault();
        setError("");
        setBusy(true);
        try {
          await desktop.restartWithHost(
            external
              ? { kind: "external", origin: origin.trim() }
              : { kind: "local" },
          );
        } catch (error) {
          setError(desktopErrorMessage(error));
        } finally {
          setBusy(false);
        }
      }}
    >
      <fieldset className="space-y-3" disabled={busy}>
        <legend className="mb-3 font-medium">{t("host")}</legend>
        {[false, true].map((value) => (
          <label
            key={String(value)}
            className="flex items-center gap-3 text-sm"
          >
            <input
              type="radio"
              name="host"
              checked={external === value}
              onChange={() => {
                setExternal(value);
                setError("");
              }}
            />
            <span>{value ? t("externalHost") : t("localHost")}</span>
            <span className="text-muted-foreground">
              {value ? t("connectHost") : t("useComputer")}
            </span>
          </label>
        ))}
        {external && (
          <Input
            type="url"
            required
            aria-label={t("hostAddress")}
            placeholder="https://dream.example.com"
            value={origin}
            onChange={(e) => setOrigin(e.target.value)}
          />
        )}
      </fieldset>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2">
        {!desktop.externalOrigin && !external && (
          <Button
            type="button"
            variant="outline"
            onClick={() => void desktop.openHostManager()}
          >
            {t("openHostManager")}
          </Button>
        )}
        <Button type="submit" disabled={busy || !changed}>
          {t("restartHostChoice")}
        </Button>
      </div>
    </form>
  );
}
