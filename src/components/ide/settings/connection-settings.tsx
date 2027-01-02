import {
  Ellipsis,
  FileText,
  Globe,
  Monitor,
  Pencil,
  Play,
  Plus,
  Power,
  PowerOff,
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
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { FieldError } from "@/components/ui/field";
import { Spinner } from "@/components/ui/spinner";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { getDesktopApi } from "@/lib/electron";
import { cn } from "@/lib/utils";
import type { DesktopApi, SavedHost } from "@/types/ide";
import { hostLabel, useHostPicker } from "../connection/host-picker-context";
import {
  HostActionDialog,
  HostActionItems,
  type HostActionRequest,
  useLocalHost,
  useRemoteHost,
} from "./host-controls";
import {
  SettingsGroup,
  SettingsSectionHeader,
  SettingsSwitchRow,
} from "./settings-shared";

type Picker = NonNullable<ReturnType<typeof useHostPicker>>;

/** Also the startup screen shown while there is no Host to open. */
export function ConnectionSettings() {
  const desktop = getDesktopApi();
  const picker = useHostPicker();
  const t = useTranslations("settings");
  const connection = useTranslations("hostConnection");
  const common = useTranslations("common");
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

  return (
    <div className="space-y-4">
      {picker.error && (
        <FieldError className="wrap-anywhere">{picker.error}</FieldError>
      )}
      <SettingsSectionHeader title={t("connections")}>
        <Button size="sm" onClick={() => picker.edit()}>
          <Plus /> {t("addHost")}
        </Button>
      </SettingsSectionHeader>
      <ConnectionList
        desktop={desktop}
        picker={picker}
        setup={setup}
        origin={origin}
      >
        {hosts.map((host) => (
          <ExternalHostRow
            key={host.origin}
            host={host}
            picker={picker}
            setup={setup}
            current={host.origin === origin}
          />
        ))}
      </ConnectionList>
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

/** This computer, the saved Hosts and this computer's startup setting. */
function ConnectionList({
  desktop,
  picker,
  setup,
  origin,
  children,
}: {
  desktop: DesktopApi;
  picker: Picker;
  setup: boolean;
  origin?: string | null;
  children: ReactNode;
}) {
  const t = useTranslations("settings");
  const connection = useTranslations("hostConnection");
  const common = useTranslations("common");
  const ready = useConnectionState().status === "ready" && !setup;
  const { status, error, busy, run } = useLocalHost(desktop);
  const [request, setRequest] = useState<HostActionRequest>();
  const embedded = desktop.hostMode === "in-process";
  const running = status?.running ? status : null;
  const host =
    running && !running.external
      ? { instance: running.pid, workload: running.workload }
      : null;
  const canStart = Boolean(status && !status.running && !status.problem);
  const stale = Boolean(running?.stale);

  async function control(chosen: "start" | "restart" | "stop") {
    const done = await run(chosen, running?.pid);
    // The startup screen has no workspace to reconnect by itself.
    if (done && chosen !== "stop" && setup && !origin) picker.connect();
  }

  let action: ReactNode = null;
  if (busy && busy !== "automatic" && busy !== "logs")
    action = <Spinner className="mx-2" />;
  else if (origin)
    action = (
      <RowButton onClick={() => picker.connect()}>
        {setup ? t("useComputer") : t("switchHost")}
      </RowButton>
    );
  else if (!ready && canStart)
    action = (
      <RowButton onClick={() => void control("start")}>
        {t("startHost")}
      </RowButton>
    );
  else if (stale && host)
    action = (
      <RowButton
        onClick={() =>
          setRequest({ action: "restart", instance: host.instance })
        }
      >
        {t("restartHost")}
      </RowButton>
    );
  else if (!ready)
    action = (
      <RowButton onClick={() => picker.connect()}>
        {connection("reconnect")}
      </RowButton>
    );

  let state = common("unknown");
  if (embedded || running) state = t("hostRunning");
  else if (canStart) state = t("hostStopped");

  return (
    <>
      <SettingsGroup>
        <HostRow
          local
          name={t("thisComputer")}
          connected={!origin && ready}
          details={[
            state,
            running?.version && `v${running.version}`,
            stale && t("hostRestartNeeded"),
          ]}
          error={error || status?.problem}
          action={action}
          menu={
            !embedded && (
              <>
                {canStart && (
                  <DropdownMenuItem
                    disabled={Boolean(busy)}
                    onClick={() => void control("start")}
                  >
                    <Play /> {t("startHost")}
                  </DropdownMenuItem>
                )}
                {host && (
                  <HostActionItems
                    host={host}
                    disabled={Boolean(busy)}
                    onRequest={setRequest}
                  />
                )}
                {running?.external && (
                  <MenuNote>{t("hostManagedElsewhere")}</MenuNote>
                )}
                {status && (canStart || running) && <DropdownMenuSeparator />}
                <DropdownMenuItem
                  disabled={Boolean(busy)}
                  onClick={() => void run("logs")}
                >
                  <FileText /> {t("showHostLog")}
                </DropdownMenuItem>
              </>
            )
          }
        />
        {children}
      </SettingsGroup>
      {status && (
        <SettingsGroup>
          <SettingsSwitchRow
            label={t("startHostAutomatically")}
            description={t("startHostAutomaticallyDescription")}
            disabled={Boolean(busy)}
            checked={status.automatic}
            onCheckedChange={(checked) => void run("automatic", checked)}
          />
        </SettingsGroup>
      )}
      <HostActionDialog
        request={request}
        host={host}
        disabled={Boolean(busy)}
        onConfirm={(chosen) => void control(chosen)}
        onClose={() => setRequest(undefined)}
      />
    </>
  );
}

function ExternalHostRow({
  host: saved,
  picker,
  setup,
  current,
}: {
  host: SavedHost;
  picker: Picker;
  setup: boolean;
  /** The Host this window is on, or the one it failed to open at startup. */
  current: boolean;
}) {
  const t = useTranslations("settings");
  const connection = useTranslations("hostConnection");
  const common = useTranslations("common");
  const selected = current && !setup;
  const ready = useConnectionState().status === "ready" && selected;
  const name = hostLabel(saved);
  const { status, outdated, busy, notice, error, run } = useRemoteHost({
    name,
    selected,
  });
  const [request, setRequest] = useState<HostActionRequest>();
  const host =
    status?.manager && status.controllable
      ? { instance: status.instanceId, workload: status.workload }
      : null;
  let note = "";
  if (outdated) note = t("hostControlsUnavailable");
  else if (status?.manager && !status.controllable)
    note = t("hostManagedElsewhere");
  // The Host in use counts as enabled, and connecting saves it that way.
  const disabled = saved.enabled === false && !current;

  let action: ReactNode = null;
  if (busy) action = <Spinner className="mx-2" />;
  else if (!ready && !disabled) {
    let label = t("switchHost");
    if (current) label = connection("reconnect");
    else if (setup) label = t("hostConnect");
    action = (
      <RowButton onClick={() => picker.connect(saved)}>{label}</RowButton>
    );
  }

  return (
    <>
      <HostRow
        name={name}
        connected={ready}
        disabled={disabled}
        details={[saved.origin, status?.version && `v${status.version}`]}
        notice={notice}
        error={error}
        action={action}
        menu={
          <>
            {host && (
              <HostActionItems
                host={host}
                disabled={busy}
                onRequest={setRequest}
              />
            )}
            {note && <MenuNote>{note}</MenuNote>}
            {(host || note) && <DropdownMenuSeparator />}
            <DropdownMenuItem onClick={() => picker.edit(saved)}>
              <Pencil /> {common("edit")}
            </DropdownMenuItem>
            {!current && (
              <DropdownMenuItem
                onClick={() => picker.setEnabled(saved, disabled)}
              >
                {disabled ? <Power /> : <PowerOff />}
                {disabled ? t("enableHost") : t("disableHost")}
              </DropdownMenuItem>
            )}
            {!selected && (
              <DropdownMenuItem
                variant="destructive"
                onClick={() => picker.forget(saved)}
              >
                <Trash2 /> {common("delete")}
              </DropdownMenuItem>
            )}
          </>
        }
      />
      <HostActionDialog
        request={request}
        host={host}
        remote={{ name, origin: saved.origin }}
        disabled={busy}
        onConfirm={(chosen) => void run(chosen)}
        onClose={() => setRequest(undefined)}
      />
    </>
  );
}

const RowButton = ({
  children,
  onClick,
}: {
  children: ReactNode;
  onClick: () => void;
}) => (
  <Button size="sm" variant="outline" onClick={onClick}>
    {children}
  </Button>
);

/** Why Restart and Stop are missing. */
const MenuNote = ({ children }: { children: ReactNode }) => (
  <DropdownMenuGroup>
    <DropdownMenuLabel className="max-w-56 font-normal">
      {children}
    </DropdownMenuLabel>
  </DropdownMenuGroup>
);

/** Every Host's row: at most one button, for what it needs, then its menu. */
function HostRow({
  local,
  name,
  details,
  connected,
  disabled,
  notice,
  error,
  action,
  menu,
}: {
  local?: boolean;
  name: string;
  details: (string | false | null | undefined)[];
  connected: boolean;
  disabled?: boolean;
  notice?: string;
  error?: string | null;
  action: ReactNode;
  menu: ReactNode;
}) {
  const t = useTranslations("settings");
  const common = useTranslations("common");
  const Icon = local ? Monitor : Globe;
  return (
    <div className="flex items-center gap-3 px-4 py-3">
      <Icon
        className={cn(
          "size-4 shrink-0 text-muted-foreground",
          disabled && "opacity-60",
        )}
      />
      <div
        className={cn(
          "min-w-0 flex-1 select-text space-y-0.5 wrap-anywhere",
          disabled && "opacity-60",
        )}
      >
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1 font-medium text-sm">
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
          {disabled && <Badge variant="secondary">{t("hostDisabled")}</Badge>}
        </div>
        <div className="text-muted-foreground text-xs">
          {details.filter(Boolean).join(" · ")}
        </div>
        {notice && (
          <p role="status" className="text-muted-foreground text-xs">
            {notice}
          </p>
        )}
        {error && <FieldError className="text-xs">{error}</FieldError>}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {action}
        {menu && (
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  size="icon-sm"
                  variant="ghost"
                  aria-label={`${common("more")} · ${name}`}
                />
              }
            >
              <Ellipsis />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto">
              {menu}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </div>
  );
}
