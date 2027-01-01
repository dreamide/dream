import { Globe, Monitor, Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { getDesktopApi } from "@/lib/electron";
import { hostLabel, useHostPicker } from "../connection/host-picker";
import { LocalHostControls } from "./local-host-controls";
import { SettingsControlRow, SettingsGroup } from "./settings-shared";

export function HostSettings() {
  const desktop = getDesktopApi();
  const picker = useHostPicker();
  const t = useTranslations("settings");
  const connection = useTranslations("hostConnection");
  const common = useTranslations("common");
  const headingId = useId();
  const origin = desktop?.externalOrigin;
  const setup = desktop?.hostMode === "setup";
  const home = useConnectionState();

  if (!desktop || !picker) return null;
  const { hosts, starting: busy, retry } = picker;
  return (
    <div className="max-w-3xl space-y-4">
      <Tabs className="gap-5" defaultValue={origin ? "external" : "local"}>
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
        {busy ? (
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
        ) : (
          <>
            <TabsContent value="local" className="space-y-4">
              {desktop.hostMode === "in-process" ? (
                <p className="text-muted-foreground">
                  {t("hostOnThisComputer")}
                </p>
              ) : (
                <LocalHostControls desktop={desktop} />
              )}
              {(setup || origin) && (
                <div className="flex justify-end">
                  <Button onClick={() => picker.connect()}>
                    {origin ? t("useComputer") : connection("reconnect")}
                  </Button>
                </div>
              )}
            </TabsContent>
            <TabsContent value="external" className="space-y-4">
              {!!hosts.length && (
                <SettingsGroup>
                  {hosts.map((host) => {
                    const active = !setup && host.origin === origin;
                    const connected = active && home.status === "ready";
                    return (
                      <SettingsControlRow
                        key={host.origin}
                        label={hostLabel(host)}
                        description={
                          <span className="select-text wrap-anywhere">
                            {host.origin}
                          </span>
                        }
                        controlClassName="items-center gap-1 @2xl:w-auto"
                      >
                        {connected ? (
                          <span className="mr-2 text-muted-foreground text-xs">
                            {t("hostConnected")}
                          </span>
                        ) : (
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => picker.connect(host)}
                          >
                            {active || host.origin === origin
                              ? connection("reconnect")
                              : t("hostConnect")}
                          </Button>
                        )}
                        <Button
                          size="icon-sm"
                          variant="ghost"
                          aria-label={t("editHost")}
                          title={t("editHost")}
                          onClick={() => picker.edit(host)}
                        >
                          <Pencil />
                        </Button>
                        {!active && (
                          <Button
                            size="icon-sm"
                            variant="ghost"
                            aria-label={t("forgetHost")}
                            title={t("forgetHost")}
                            onClick={() => picker.forget(host)}
                          >
                            <Trash2 />
                          </Button>
                        )}
                      </SettingsControlRow>
                    );
                  })}
                </SettingsGroup>
              )}
              <div className="flex flex-wrap justify-end gap-2">
                {retry && (
                  <Button
                    variant="outline"
                    onClick={() => picker.connect(retry)}
                  >
                    {connection("reconnect")} · {hostLabel(retry)}
                  </Button>
                )}
                <Button onClick={() => picker.edit()}>
                  <Plus />
                  {t("addHost")}
                </Button>
              </div>
            </TabsContent>
          </>
        )}
      </Tabs>
      <FieldError className="wrap-anywhere">{picker.error}</FieldError>
    </div>
  );
}
