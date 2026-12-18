/** Client relay sign-in and discovery. Host sharing belongs to Dream Host Manager. */
import { Pencil, RefreshCw, Server, Unplug } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type FormEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { desktopErrorMessage, getDesktopApi } from "@/lib/electron";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { RelayConfigState, RelayMachineInfo } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { ConnectionsSettingsSection } from "../ssh/connections-settings-section";
import { SettingsGroup } from "./settings-shared";

export const RelayAndHostsSettings = () => {
  const t = useTranslations("remote");
  const sshT = useTranslations("sshHosts");
  const hostConnections = useIdeStore((s) => s.hostConnections);
  const renameHostConnection = useIdeStore((s) => s.renameHostConnection);
  const removeRelayHost = useIdeStore((s) => s.removeRelayHost);

  const [config, setConfig] = useState<RelayConfigState | null>(null);
  const [machines, setMachines] = useState<RelayMachineInfo[]>([]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [refreshError, setRefreshError] = useState<string | null>(null);
  const [connectOpen, setConnectOpen] = useState(false);
  const [editing, setEditing] = useState<RelayMachineInfo | null>(null);
  const [draftName, setDraftName] = useState("");
  const [pendingDelete, setPendingDelete] = useState<RelayMachineInfo | null>(
    null,
  );

  const refreshId = useRef(0);
  const refreshAll = useCallback(async () => {
    const request = ++refreshId.current;
    const desktop = getDesktopApi();
    try {
      const cfg = (await desktop?.relayGetConfig?.()) ?? {
        configured: false,
        relayUrl: "",
      };
      // A relay change and a background refresh can overlap. Never pair
      // one server's machine list with another server's address.
      let listed: RelayMachineInfo[] = [];
      try {
        if (cfg.configured && desktop?.relayListMachines) {
          listed = (await desktop.relayListMachines()).machines;
        }
      } finally {
        if (request === refreshId.current) {
          setConfig(cfg);
          setMachines(listed);
          setRefreshError(null);
        }
      }
    } catch (reason) {
      if (request !== refreshId.current) return;
      setMachines([]);
      setRefreshError(desktopErrorMessage(reason));
    }
  }, []);

  useEffect(() => {
    void refreshAll();
    const timer = window.setInterval(() => void refreshAll(), 10_000);
    return () => window.clearInterval(timer);
  }, [refreshAll]);

  const run = async (work: () => Promise<void>) => {
    setActionError(null);
    setBusy(true);
    try {
      await work();
    } catch (reason) {
      setActionError(desktopErrorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const localMachineId = hostConnections.find(
    (host) => host.id === LOCAL_HOST_ID,
  )?.hostId;
  const displayedError = actionError ?? refreshError;

  const renameMachine = (machine: RelayMachineInfo) => {
    setActionError(null);
    setDraftName(machine.name);
    setEditing(machine);
  };

  const saveName = (event: FormEvent) => {
    event.preventDefault();
    const name = draftName.trim();
    const desktop = getDesktopApi();
    if (!editing || !name || busy || !desktop?.relayRenameMachine) return;
    const target = editing;
    const rename = desktop.relayRenameMachine;
    void run(async () => {
      const updated = await rename(target.id, name);
      setMachines((current) =>
        current.map((m) => (m.id === updated.id ? updated : m)),
      );
      setEditing(null);
      const saved = hostConnections.find((connection) =>
        connection.routes.some(
          (route) =>
            route.kind === "relay" &&
            route.machineId === target.id &&
            route.relayUrl === config?.relayUrl,
        ),
      );
      if (saved && saved.label === target.name) {
        renameHostConnection(saved.id, updated.name);
      }
    });
  };

  return (
    <>
      <ConnectionsSettingsSection
        relayUrl={config?.configured ? config.relayUrl : null}
        loading={!config && !refreshError}
        machines={machines.filter((machine) => machine.id !== localMachineId)}
        relayBusy={busy}
        onConnectRelay={
          config && !config.configured ? () => setConnectOpen(true) : undefined
        }
        onRenameMachine={renameMachine}
        onRemoveMachine={setPendingDelete}
      />

      <div className="space-y-4">
        {config?.configured && (
          <SettingsGroup>
            <div className="flex flex-wrap items-center gap-3 px-4 py-3">
              <Server className="size-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0 flex-1 basis-48">
                <div className="font-medium text-sm">
                  {t("relayServerTitle")}
                </div>
                <div className="truncate font-mono text-muted-foreground text-xs">
                  {config.relayUrl}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  aria-label={t("checkAgain")}
                  disabled={busy}
                  onClick={() => void run(refreshAll)}
                  size="icon-sm"
                  title={t("checkAgain")}
                  type="button"
                  variant="ghost"
                >
                  <RefreshCw className="size-3.5" />
                </Button>
                <Button
                  disabled={busy}
                  onClick={() => setConnectOpen(true)}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Pencil className="size-3.5" />
                  {t("change")}
                </Button>
                <Button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await getDesktopApi()?.relayDisconnect?.();
                      await refreshAll();
                    })
                  }
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  <Unplug className="size-3.5" />
                  {t("disconnectRelay")}
                </Button>
              </div>
            </div>
          </SettingsGroup>
        )}

        {displayedError && !editing ? (
          <p
            className="select-text break-words text-destructive text-sm"
            role="alert"
          >
            {displayedError}
          </p>
        ) : null}
      </div>
      {editing && (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open && !busy) {
              setActionError(null);
              setEditing(null);
            }
          }}
        >
          <DialogContent className="sm:max-w-md">
            <form className="grid gap-4" onSubmit={saveName}>
              <DialogHeader>
                <DialogTitle className="break-words">
                  {t("renameMachine", { name: editing.name })}
                </DialogTitle>
                <DialogDescription>{t("renameMachineHint")}</DialogDescription>
              </DialogHeader>
              <div className="grid gap-1.5">
                <Label htmlFor="relay-machine-name">
                  {t("deviceNameLabel")}
                </Label>
                <Input
                  autoFocus
                  disabled={busy}
                  id="relay-machine-name"
                  maxLength={80}
                  onChange={(e) => setDraftName(e.target.value)}
                  onFocus={(e) => e.target.select()}
                  value={draftName}
                />
              </div>
              {actionError && (
                <p
                  className="break-words text-destructive text-sm"
                  role="alert"
                >
                  {actionError}
                </p>
              )}
              <DialogFooter>
                <Button
                  disabled={busy}
                  onClick={() => {
                    setActionError(null);
                    setEditing(null);
                  }}
                  type="button"
                  variant="ghost"
                >
                  {t("cancel")}
                </Button>
                <Button
                  disabled={
                    busy ||
                    !draftName.trim() ||
                    draftName.trim() === editing.name
                  }
                  type="submit"
                >
                  {busy && <Spinner className="size-3.5" />}
                  {t("save")}
                </Button>
              </DialogFooter>
            </form>
          </DialogContent>
        </Dialog>
      )}

      {connectOpen && config ? (
        <RelayConnectDialog
          defaultRelayUrl={config.relayUrl}
          isChange={config.configured}
          onClose={() => setConnectOpen(false)}
          onConnected={async () => {
            setConnectOpen(false);
            await refreshAll();
          }}
        />
      ) : null}

      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null);
        }}
        open={pendingDelete !== null}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {sshT("removeTitle", { name: pendingDelete?.name ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t("removeMachineDescription")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              onClick={() => {
                const target = pendingDelete;
                setPendingDelete(null);
                if (!target) return;
                void run(async () => {
                  await getDesktopApi()?.relayDeleteMachine?.(target.id);
                  await removeRelayHost(target.id);
                  await refreshAll();
                });
              }}
              variant="destructive"
            >
              {sshT("remove")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
};

const RelayConnectDialog = ({
  defaultRelayUrl,
  isChange,
  onClose,
  onConnected,
}: {
  defaultRelayUrl: string;
  isChange: boolean;
  onClose: () => void;
  onConnected: () => Promise<void>;
}) => {
  const t = useTranslations("remote");
  const [relayUrl, setRelayUrl] = useState(defaultRelayUrl);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!relayUrl.trim() || !apiKey.trim() || busy) return;
    setError(null);
    setBusy(true);
    try {
      await getDesktopApi()?.relayConnect?.({
        relayUrl: relayUrl.trim(),
        apiKey: apiKey.trim(),
      });
      await onConnected();
    } catch (reason) {
      setError(desktopErrorMessage(reason));
      setBusy(false);
    }
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
      open
    >
      <DialogContent className="sm:max-w-md">
        <form className="grid gap-4" onSubmit={submit}>
          <DialogHeader>
            <DialogTitle>
              {isChange ? t("relayChangeTitle") : t("relayConnectTitle")}
            </DialogTitle>
            <DialogDescription>
              {isChange
                ? t("relayChangeDescription")
                : t("relayConnectDescription")}
            </DialogDescription>
          </DialogHeader>

          <div className="grid gap-1.5">
            <Label htmlFor="desktop-relay-url">{t("relayServerLabel")}</Label>
            <Input
              autoFocus
              className="font-mono text-xs"
              disabled={busy}
              id="desktop-relay-url"
              onChange={(e) => setRelayUrl(e.target.value)}
              placeholder="https://relay.example.com"
              spellCheck={false}
              value={relayUrl}
            />
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="desktop-relay-key">{t("relayKeyLabel")}</Label>
            <Input
              autoComplete="new-password"
              className="font-mono text-xs"
              disabled={busy}
              id="desktop-relay-key"
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={t("relayKeyPlaceholder")}
              spellCheck={false}
              type="password"
              value={apiKey}
            />
          </div>

          {error ? (
            <p
              className="select-text break-words text-destructive text-sm"
              role="alert"
            >
              {error}
            </p>
          ) : null}

          <DialogFooter>
            <Button
              disabled={busy}
              onClick={onClose}
              type="button"
              variant="ghost"
            >
              {t("cancel")}
            </Button>
            <Button
              disabled={busy || !relayUrl.trim() || !apiKey.trim()}
              type="submit"
            >
              {busy ? (
                <>
                  <Spinner className="size-3.5" />
                  {t("relayConnecting")}
                </>
              ) : isChange ? (
                t("relaySaveAction")
              ) : (
                t("relayConnectAction")
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
