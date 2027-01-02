import {
  ArrowRightLeft,
  ChevronLeft,
  ChevronRight,
  Ellipsis,
  Globe,
  Monitor,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Badge } from "@/components/ui/badge";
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
import type { DesktopApi } from "@/types/ide";
import { hostLabel, useHostPicker } from "../connection/host-picker-context";
import {
  LocalHostControls,
  RemoteHostControls,
  useLocalHost,
} from "./host-controls";
import { SettingsGroup, SettingsSectionHeader } from "./settings-shared";

type Target = "connections" | "localControls" | "remoteControls";

export function ConnectionSettings({
  section,
  onNavigate,
}: {
  section?: Target;
  onNavigate?: (target: Target) => void;
}) {
  const desktop = getDesktopApi();
  const picker = useHostPicker();
  const t = useTranslations("settings");
  const connection = useTranslations("hostConnection");
  const common = useTranslations("common");
  const home = useConnectionState();
  // The standalone startup screen has no Settings navigation.
  const [setupTarget, setSetupTarget] = useState<Target>("connections");
  const target = section ?? setupTarget;
  const navigate = onNavigate ?? setSetupTarget;
  if (!desktop || !picker) return null;

  const setup = desktop.hostMode === "setup";
  const origin = setup ? picker.setupOrigin : desktop.externalOrigin;
  const { hosts, retry } = picker;

  if (picker.starting) {
    return (
      <div className="flex items-center gap-3 text-sm" role="status">
        <Spinner />
        <Shimmer as="span" className="wrap-anywhere">
          {connection("connectingTo", { host: origin || t("localHost") })}
        </Shimmer>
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

  if (target !== "connections") {
    const current = hosts.find((host) => host.origin === origin);
    return (
      <div className="space-y-5">
        <Button
          variant="ghost"
          size="sm"
          className="-ms-2"
          onClick={() => navigate("connections")}
        >
          <ChevronLeft /> {t("connections")}
        </Button>
        {target === "remoteControls" && origin && !setup ? (
          <RemoteHostControls
            name={current ? hostLabel(current) : origin}
            origin={origin}
          />
        ) : (
          <LocalHostControls desktop={desktop} />
        )}
      </div>
    );
  }

  const ready = !setup && home.status === "ready";
  const localSelected = !setup && !origin;
  return (
    <div className="space-y-8">
      {picker.error && (
        <FieldError className="wrap-anywhere">{picker.error}</FieldError>
      )}
      <SettingsSectionHeader title={t("connections")}>
        <Button size="sm" onClick={() => picker.edit()}>
          <Plus /> {t("addHost")}
        </Button>
      </SettingsSectionHeader>
      <HostList
        desktop={desktop}
        selected={localSelected}
        ready={ready}
        onControls={() => navigate("localControls")}
        connect={
          !setup && origin ? (
            <HostMenu
              label={t("thisComputer")}
              onSwitch={() => picker.connect()}
            />
          ) : !ready ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() => picker.connect()}
            >
              {origin ? t("useComputer") : connection("reconnect")}
            </Button>
          ) : null
        }
      >
        {hosts.map((host) => {
          const selected = !setup && host.origin === origin;
          const label = hostLabel(host);
          return (
            <HostRow
              key={host.origin}
              name={label}
              connected={selected && ready}
              detail={host.origin}
              onControls={
                selected ? () => navigate("remoteControls") : undefined
              }
              connect={
                setup || (selected && !ready) ? (
                  <Button
                    size="sm"
                    variant="outline"
                    onClick={() => picker.connect(host)}
                  >
                    {host.origin === origin
                      ? connection("reconnect")
                      : t("hostConnect")}
                  </Button>
                ) : null
              }
            >
              <HostMenu
                label={label}
                onSwitch={
                  !setup && !selected ? () => picker.connect(host) : undefined
                }
              >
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
              </HostMenu>
              <Switch
                aria-label={host.name ? `${label} · ${host.origin}` : label}
                checked={host.enabled !== false}
                onCheckedChange={(enabled) => picker.setEnabled(host, enabled)}
              />
            </HostRow>
          );
        })}
      </HostList>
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
  );
}

function HostMenu({
  label,
  onSwitch,
  children,
}: {
  label: string;
  onSwitch?: () => void;
  children?: ReactNode;
}) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  return (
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
        {onSwitch && (
          <DropdownMenuItem onClick={onSwitch}>
            <ArrowRightLeft /> {t("switchHost")}
          </DropdownMenuItem>
        )}
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function HostList({
  desktop,
  selected,
  ready,
  onControls,
  connect,
  children,
}: {
  desktop: DesktopApi;
  selected: boolean;
  ready: boolean;
  onControls: () => void;
  connect: ReactNode;
  children: ReactNode;
}) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const embedded = desktop.hostMode === "in-process";
  const { status, error, busy, run } = useLocalHost(desktop);
  const state =
    embedded || status?.running
      ? t("hostRunning")
      : status && !status.problem
        ? t("hostStopped")
        : common("unknown");
  return (
    <>
      <SettingsGroup label={t("hosts")}>
        <HostRow
          local
          name={t("thisComputer")}
          connected={selected && ready}
          detail={[
            t("localHost"),
            state,
            status?.running && status.stale && t("hostRestartNeeded"),
          ]
            .filter(Boolean)
            .join(" · ")}
          onControls={embedded ? undefined : onControls}
          connect={connect}
        />
        {children}
      </SettingsGroup>
      {!embedded && (
        <SettingsGroup label={t("thisComputer")}>
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div className="space-y-1">
              <div className="font-medium text-sm">
                {t("startHostAutomatically")}
              </div>
              <p className="text-muted-foreground text-xs">
                {t("startHostAutomaticallyDescription")}
              </p>
            </div>
            {status ? (
              <Switch
                aria-label={t("startHostAutomatically")}
                disabled={busy}
                checked={status.automatic}
                onCheckedChange={(checked) => void run("automatic", checked)}
              />
            ) : (
              !error && <Spinner />
            )}
          </div>
          {error && <FieldError className="px-4 py-3">{error}</FieldError>}
        </SettingsGroup>
      )}
    </>
  );
}

function HostRow({
  local,
  name,
  detail,
  connected,
  onControls,
  connect,
  children,
}: {
  local?: boolean;
  name: string;
  detail: string;
  connected: boolean;
  onControls?: () => void;
  connect: ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations("settings");
  const Icon = local ? Monitor : Globe;
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-3">
      <Icon className="size-4 shrink-0 text-muted-foreground" />
      <div className="min-w-0 flex-1 basis-40 select-text wrap-anywhere">
        <div className="flex flex-wrap items-center gap-2 font-medium text-sm">
          {name}
          {connected && (
            <Badge
              variant="secondary"
              className="gap-1.5 bg-emerald-50 text-emerald-700 dark:bg-emerald-500/15 dark:text-emerald-400"
            >
              <span aria-hidden className="size-1.5 rounded-full bg-current" />
              {t("hostConnected")}
            </Badge>
          )}
        </div>
        <div className="mt-0.5 text-muted-foreground text-xs">{detail}</div>
      </div>
      <div className="ms-auto flex flex-wrap items-center justify-end gap-2">
        {connect}
        {onControls && (
          <Button
            size="sm"
            variant="outline"
            onClick={onControls}
            aria-label={`${t("hostControls")} · ${name}`}
          >
            {t("hostControls")} <ChevronRight />
          </Button>
        )}
        {children}
      </div>
    </div>
  );
}
