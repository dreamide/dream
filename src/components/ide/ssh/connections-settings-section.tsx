/**
 * Settings > Connections > SSH machines: direct SSH hosts reached with your
 * own OpenSSH config and keys. (Relay machines are managed automatically under
 * Remote access above.)
 */
import {
  Pencil,
  Plug,
  PlugZap,
  Plus,
  SquareTerminal,
  Trash2,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot, type StatusDotColor } from "@/components/ui/status-dot";
import { desktopErrorMessage } from "@/lib/electron";
import type { HostConnectionState, SshHostConfig } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { SettingsGroup } from "../settings/settings-shared";
import {
  EMPTY_HOST_FORM,
  type HostFormValues,
  SshHostDialog,
  useAddSshHost,
  useHostStateLabel,
} from "./ssh-hosts-settings-section";

const STATE_DOTS: Record<
  HostConnectionState,
  { color: StatusDotColor; pulse: boolean }
> = {
  connected: { color: "green", pulse: false },
  connecting: { color: "amber", pulse: true },
  disconnected: { color: "neutral", pulse: false },
  failed: { color: "red", pulse: false },
  idle: { color: "neutral", pulse: false },
  reconnecting: { color: "amber", pulse: true },
};

export function ConnectionsSettingsSection() {
  const sshT = useTranslations("sshHosts");
  const sshHosts = useIdeStore((state) => state.settings.sshHosts);
  const hosts = useIdeStore((state) => state.hosts);
  const stateLabel = useHostStateLabel();
  const saveSsh = useAddSshHost();

  const [sshForm, setSshForm] = useState<{ edit?: SshHostConfig } | null>(null);
  const [pendingRemove, setPendingRemove] = useState<SshHostConfig | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const run = async (work: () => Promise<unknown>) => {
    setError(null);
    setBusy(true);
    try {
      await work();
    } catch (reason) {
      setError(desktopErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const save = (values: HostFormValues) => {
    const editing = sshForm?.edit;
    setSshForm(null);
    void run(async () => {
      const state = useIdeStore.getState();
      if (editing) {
        await state.updateSshHost(editing.id, values);
      } else {
        const created = saveSsh(values);
        await state.connectHost(created.id);
      }
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-medium text-base">{sshT("settingsTitle")}</h3>
          <p className="text-muted-foreground text-sm">
            {sshT("settingsDescription")}
          </p>
        </div>
        <Button
          disabled={busy}
          onClick={() => setSshForm({})}
          size="sm"
          type="button"
          variant="outline"
        >
          <Plus className="size-4" />
          {sshT("add")}
        </Button>
      </div>

      {error ? (
        <p className="break-words text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      <SettingsGroup>
        {sshHosts.length === 0 ? (
          <p className="px-4 py-3 text-muted-foreground text-sm">
            {sshT("noHosts")}
          </p>
        ) : (
          sshHosts.map((host) => {
            const runtime = hosts[host.id];
            const state = runtime?.state ?? "idle";
            const live = state === "connected" || state === "reconnecting";
            const connecting = state === "connecting";
            const dot = STATE_DOTS[state];
            return (
              <div className="flex items-center gap-3 px-4 py-3" key={host.id}>
                <SquareTerminal className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium text-sm">
                    {host.label || host.target}
                  </div>
                  <div className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs">
                    <span className="truncate font-mono" title={host.target}>
                      {host.target}
                    </span>
                    <Badge className="shrink-0 gap-1.5" variant="outline">
                      <StatusDot color={dot.color} pulse={dot.pulse} />
                      {stateLabel(state)}
                    </Badge>
                  </div>
                  {runtime?.error ? (
                    <div className="mt-1 select-text whitespace-pre-wrap break-words text-destructive text-xs">
                      {runtime.error}
                    </div>
                  ) : null}
                </div>
                <Button
                  aria-busy={connecting}
                  disabled={busy || connecting}
                  onClick={() =>
                    void run(() =>
                      live
                        ? useIdeStore.getState().disconnectHost(host.id)
                        : useIdeStore.getState().connectHost(host.id),
                    )
                  }
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  {connecting ? (
                    <Spinner className="size-3.5" />
                  ) : live ? (
                    <Plug className="size-3.5" />
                  ) : (
                    <PlugZap className="size-3.5" />
                  )}
                  {connecting
                    ? sshT("stateConnecting")
                    : live
                      ? sshT("disconnect")
                      : sshT("connect")}
                </Button>
                <div className="flex shrink-0 items-center">
                  <Button
                    aria-label={sshT("edit")}
                    disabled={busy}
                    onClick={() => setSshForm({ edit: host })}
                    size="icon-sm"
                    title={sshT("edit")}
                    type="button"
                    variant="ghost"
                  >
                    <Pencil className="size-3.5" />
                  </Button>
                  <Button
                    aria-label={sshT("remove")}
                    disabled={busy}
                    onClick={() => setPendingRemove(host)}
                    size="icon-sm"
                    title={sshT("remove")}
                    type="button"
                    variant="ghost"
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </SettingsGroup>

      {sshForm ? (
        <SshHostDialog
          initial={sshForm.edit ?? EMPTY_HOST_FORM}
          isNew={!sshForm.edit}
          onCancel={() => setSshForm(null)}
          onSave={save}
        />
      ) : null}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setPendingRemove(null);
        }}
        open={pendingRemove !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {sshT("removeTitle", {
                name: pendingRemove?.label || pendingRemove?.target || "",
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {sshT("removeDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{sshT("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (pendingRemove) {
                  void run(() =>
                    useIdeStore.getState().removeSshHost(pendingRemove.id),
                  );
                }
                setPendingRemove(null);
              }}
              variant="destructive"
            >
              {sshT("remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
