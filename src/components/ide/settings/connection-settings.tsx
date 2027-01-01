import { Ellipsis, Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { getDesktopApi } from "@/lib/electron";
import { hostLabel, useHostPicker } from "../connection/host-picker";
import { LocalHostControls } from "./local-host-controls";
import { SettingsGroup, SettingsSectionHeader } from "./settings-shared";

export function ConnectionSettings() {
  const desktop = getDesktopApi();
  const picker = useHostPicker();
  const t = useTranslations("settings");
  const connection = useTranslations("hostConnection");
  const common = useTranslations("common");
  const home = useConnectionState();
  if (!desktop || !picker) return null;

  const setup = desktop.hostMode === "setup";
  const origin = setup ? picker.setupOrigin : desktop.externalOrigin;
  const { hosts, retry } = picker;

  if (picker.starting) {
    return (
      <div className="flex items-center gap-3 text-sm" role="status">
        <Spinner />
        {connection("connectingTo", { host: origin || t("localHost") })}
        {origin && picker.cancellable && (
          <Button
            variant="ghost"
            onClick={() => void desktop.restartWithHost({ kind: "cancel" })}
          >
            {common("cancel")}
          </Button>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-8">
      {picker.error && (
        <FieldError className="wrap-anywhere">{picker.error}</FieldError>
      )}
      <SettingsSectionHeader title={t("connections")}>
        {setup && (
          <Button size="sm" variant="outline" onClick={() => picker.connect()}>
            {origin ? t("useComputer") : connection("reconnect")}
          </Button>
        )}
        <Button size="sm" onClick={() => picker.edit()}>
          <Plus />
          {t("addHost")}
        </Button>
      </SettingsSectionHeader>
      {desktop.hostMode === "in-process" ? (
        <SettingsGroup label={t("localHost")}>
          <div className="px-4 py-3 font-medium text-sm">
            {t("hostOnThisComputer")}
          </div>
        </SettingsGroup>
      ) : (
        <LocalHostControls desktop={desktop} />
      )}
      <div className="space-y-3">
        <SettingsGroup label={t("externalHost")}>
          {hosts.length === 0 && (
            <p className="px-4 py-5 text-center text-muted-foreground text-sm">
              {t("noExternalConnections")}
            </p>
          )}
          {hosts.map((host) => {
            const selected = !setup && host.origin === origin;
            const label = hostLabel(host);
            return (
              <div
                key={host.origin}
                className="flex items-center gap-3 px-4 py-3"
              >
                <div className="min-w-0 flex-1 select-text wrap-anywhere">
                  <div className="font-medium text-sm">{label}</div>
                  <div className="text-muted-foreground text-xs">
                    {host.origin}
                  </div>
                </div>
                {(setup || (selected && home.status !== "ready")) && (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => picker.connect(host)}
                  >
                    {setup && host.origin !== origin
                      ? t("hostConnect")
                      : connection("reconnect")}
                  </Button>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={
                      <Button
                        size="icon-sm"
                        variant="ghost"
                        aria-label={`${common("more")} · ${label}`}
                      />
                    }
                  >
                    <Ellipsis />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-auto">
                    <DropdownMenuItem onClick={() => picker.edit(host)}>
                      <Pencil /> {common("edit")}
                    </DropdownMenuItem>
                    {!selected && (
                      <DropdownMenuItem
                        variant="destructive"
                        onClick={() => picker.forget(host)}
                      >
                        <Trash2 /> {common("delete")}
                      </DropdownMenuItem>
                    )}
                  </DropdownMenuContent>
                </DropdownMenu>
                <Switch
                  checked={host.enabled !== false}
                  aria-label={
                    host.name ? `${label} · ${host.origin}` : host.origin
                  }
                  aria-description={t("externalConnectionHint")}
                  title={t("externalConnectionHint")}
                  onCheckedChange={(enabled) =>
                    picker.setEnabled(host, enabled)
                  }
                />
              </div>
            );
          })}
        </SettingsGroup>
        {retry && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => picker.connect(retry)}
          >
            {connection("reconnect")} · {hostLabel(retry)}
          </Button>
        )}
      </div>
    </div>
  );
}
