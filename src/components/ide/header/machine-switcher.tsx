import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import {
  Check,
  ChevronDown,
  Laptop,
  Lock,
  Server,
  Settings2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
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
import { StatusDot, type StatusDotColor } from "@/components/ui/status-dot";
import { getClientPlatform } from "@/lib/connections/platform";
import { useWebRelay, webRelay } from "@/lib/connections/relay-web";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { cn } from "@/lib/utils";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { type ActivitySummary, summarizeActivity } from "./project-tab-status";
import { useProjectActivity } from "./use-project-activity";

interface MachineEntry {
  id: string;
  label: string;
  isLocal: boolean;
  dotColor: StatusDotColor;
  dotPulse: boolean;
  statusText: string;
  activity: ActivitySummary;
}

const ACTIVITY_COLOR: Record<Exclude<ActivitySummary, null>, StatusDotColor> = {
  awaitingAnswer: "amber",
  completed: "green",
  running: "blue",
};

const ACTIVITY_PRIORITY: Record<Exclude<ActivitySummary, null>, number> = {
  awaitingAnswer: 3,
  completed: 2,
  running: 1,
};

/**
 * Top-bar Machine Switcher: scopes Code tabs and Chats to the active
 * machine while surfacing live status and background activity dots for all
 * other machines. Settings supplies its own selection so inspecting a
 * different host leaves the underlying workspace and project in place.
 */
export const MachineSwitcher = ({
  selection,
}: {
  selection?: { hostId: string; onChange: (id: string) => void };
}) => {
  const sshT = useTranslations("sshHosts");
  const t = useTranslations("connections");
  const remoteT = useTranslations("remote");
  const appReady = useIdeStore((s) => s.appReady);
  const activeHostId = useIdeStore((s) => s.activeHostId);
  const setActiveHostId = useIdeStore((s) => s.setActiveHostId);
  const setSettingsSection = useIdeStore((s) => s.setSettingsSection);
  const setSettingsOpen = useIdeStore((s) => s.setSettingsOpen);
  const projects = useIdeStore((s) => s.projects);
  const closedProjects = useIdeStore((s) => s.closedProjects);
  const activeProjectId = useIdeStore((s) => s.activeProjectId);
  const hosts = useIdeStore((s) => s.hosts);
  const homeConnection = useConnectionState(LOCAL_HOST_ID);
  const hostChoices = useHostChoices();
  const activity = useProjectActivity();
  const platform = getClientPlatform();
  const relay = useWebRelay();

  const machines = useMemo<MachineEntry[]>(() => {
    const allProjects = [...projects, ...closedProjects];
    const activityFor = (hostId: string) =>
      summarizeActivity(
        activity,
        allProjects
          .filter((project) => getProjectHostId(project) === hostId)
          .map((project) => project.id),
        activeProjectId,
      );

    if (platform.webMode === "relay") {
      return relay.machines.map((machine) => ({
        id: machine.id,
        label: machine.name,
        isLocal: false,
        dotColor: machine.online ? "green" : "neutral",
        dotPulse: false,
        statusText: machine.online
          ? remoteT("machineOnline")
          : remoteT("machineOffline"),
        activity:
          machine.id === relay.selectedMachineId
            ? activityFor(LOCAL_HOST_ID)
            : null,
      }));
    }

    const list: MachineEntry[] = [];
    if (platform.kind === "desktop") {
      const ready = homeConnection.status === "ready";
      const connecting = homeConnection.status === "connecting";
      list.push({
        id: LOCAL_HOST_ID,
        label: sshT("localMachine"),
        isLocal: true,
        dotColor: ready ? "green" : connecting ? "amber" : "neutral",
        dotPulse: connecting,
        statusText: ready
          ? t("ready")
          : connecting
            ? t("connecting")
            : remoteT("machineOffline"),
        activity: activityFor(LOCAL_HOST_ID),
      });
    }

    for (const choice of hostChoices) {
      const runtime = hosts[choice.id];
      const state = runtime?.state ?? "idle";
      const dotColor: StatusDotColor =
        state === "connected"
          ? "green"
          : state === "connecting" || state === "reconnecting"
            ? "amber"
            : state === "failed"
              ? "red"
              : "neutral";
      const statusText =
        state === "connected"
          ? t("ready")
          : state === "connecting" || state === "reconnecting"
            ? t("connecting")
            : state === "failed"
              ? t("blocked")
              : t("idle");
      list.push({
        id: choice.id,
        label: choice.label,
        isLocal: false,
        dotColor,
        dotPulse: state === "connecting" || state === "reconnecting",
        statusText,
        activity: activityFor(choice.id),
      });
    }

    // Fallback for single-host web mode before relay machines populate.
    if (list.length === 0) {
      const ready = homeConnection.status === "ready";
      list.push({
        id: LOCAL_HOST_ID,
        label: platform.homeLabel,
        isLocal: false,
        dotColor: ready ? "green" : "amber",
        dotPulse: !ready,
        statusText: ready ? t("ready") : t("connecting"),
        activity: activityFor(LOCAL_HOST_ID),
      });
    }

    return list;
  }, [
    activeProjectId,
    activity,
    closedProjects,
    homeConnection.status,
    hostChoices,
    hosts,
    platform.homeLabel,
    platform.kind,
    platform.webMode,
    projects,
    relay.machines,
    relay.selectedMachineId,
    remoteT,
    sshT,
    t,
  ]);

  if (!appReady || machines.length === 0) return null;

  const activeMachineId =
    platform.kind === "web" && relay.selectedMachineId
      ? relay.selectedMachineId
      : (selection?.hostId ?? activeHostId);
  const activeMachine =
    machines.find((m) => m.id === activeMachineId) ?? machines[0];

  // Most urgent activity on any machine *other* than the active one.
  let backgroundActivity: Exclude<ActivitySummary, null> | null = null;
  for (const machine of machines) {
    if (machine.id === activeMachine.id || !machine.activity) continue;
    if (
      !backgroundActivity ||
      ACTIVITY_PRIORITY[machine.activity] >
        ACTIVITY_PRIORITY[backgroundActivity]
    ) {
      backgroundActivity = machine.activity;
    }
  }

  const ActiveIcon = activeMachine.isLocal ? Laptop : Server;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={activeMachine.label}
            className="relative h-8 max-w-44 gap-1.5 px-2 text-xs font-medium text-foreground [-webkit-app-region:no-drag]"
            size="sm"
            variant="ghost"
          />
        }
      >
        <span className="relative flex shrink-0 items-center">
          <ActiveIcon className="size-3.5 text-muted-foreground" />
          <StatusDot
            className="-right-1 -bottom-0.5 absolute size-1.5"
            color={activeMachine.dotColor}
            pulse={activeMachine.dotPulse}
          />
        </span>
        <span className="truncate">{activeMachine.label}</span>
        {backgroundActivity ? (
          <StatusDot
            className="size-1.5 shrink-0"
            color={ACTIVITY_COLOR[backgroundActivity]}
          />
        ) : null}
        <ChevronDown className="size-3 shrink-0 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align={selection ? "end" : "start"} className="w-60">
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t("hosts")}</DropdownMenuLabel>
          {machines.map((machine) => {
            const Icon = machine.isLocal ? Laptop : Server;
            const selected = machine.id === activeMachine.id;
            return (
              <DropdownMenuItem
                className="flex items-center gap-2.5 py-2"
                key={machine.id}
                onClick={() => {
                  if (platform.webMode === "relay") {
                    webRelay.selectMachine(machine.id);
                    return;
                  }
                  (selection?.onChange ?? setActiveHostId)(machine.id);
                }}
              >
                <span className="relative flex shrink-0 items-center">
                  <Icon className="size-4 text-muted-foreground" />
                  <StatusDot
                    className="-right-0.5 -bottom-0.5 absolute size-1.5"
                    color={machine.dotColor}
                    pulse={machine.dotPulse}
                  />
                </span>
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate font-medium text-sm">
                    {machine.label}
                  </span>
                  <span className="truncate text-muted-foreground text-xs">
                    {machine.statusText}
                  </span>
                </span>
                {machine.activity && !selected ? (
                  <StatusDot
                    className="size-2 shrink-0"
                    color={ACTIVITY_COLOR[machine.activity]}
                  />
                ) : null}
                <Check
                  className={cn(
                    "size-3.5 shrink-0",
                    selected ? "opacity-100" : "opacity-0",
                  )}
                />
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuGroup>
        {platform.kind === "desktop" ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() => {
                setSettingsSection("connections");
                setSettingsOpen(true);
              }}
            >
              <Settings2 className="size-4" />
              {t("manageMachines")}
            </DropdownMenuItem>
          </>
        ) : platform.webMode === "relay" ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              onClick={() =>
                void webRelay
                  .lock()
                  .then(() => window.location.replace("/"))
                  .catch(() => {})
              }
            >
              <Lock className="size-4" />
              {remoteT("relayLockAction")}
            </DropdownMenuItem>
          </>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
