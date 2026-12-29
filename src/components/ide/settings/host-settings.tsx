import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";

const HOST_MODES = ["local", "external"] as const;

export function HostSettings() {
  const desktop = getDesktopApi();
  const t = useTranslations("settings");
  const idPrefix = useId();
  const [external, setExternal] = useState(Boolean(desktop?.externalOrigin));
  const [origin, setOrigin] = useState(desktop?.externalOrigin ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  if (!desktop) return null;
  const changed = external
    ? Boolean(origin.trim())
    : Boolean(desktop.externalOrigin);
  const legendId = `${idPrefix}-legend`;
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
        <legend className="mb-3 font-medium" id={legendId}>
          {t("host")}
        </legend>
        <RadioGroup
          aria-labelledby={legendId}
          disabled={busy}
          name="host"
          value={external ? "external" : "local"}
          onValueChange={(value) => {
            setExternal(value === "external");
            setError("");
          }}
        >
          {HOST_MODES.map((mode) => {
            const optionId = `${idPrefix}-${mode}`;
            const isExternal = mode === "external";
            return (
              <label
                key={mode}
                htmlFor={optionId}
                className="flex cursor-pointer items-center gap-3 text-sm has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50"
              >
                <RadioGroupItem id={optionId} value={mode} />
                <span>{isExternal ? t("externalHost") : t("localHost")}</span>
                <span className="text-muted-foreground">
                  {isExternal ? t("connectHost") : t("useComputer")}
                </span>
              </label>
            );
          })}
        </RadioGroup>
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
