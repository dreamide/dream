import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { Download, Pencil, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableRow } from "@/components/ui/table";
import { getCatalogEventsClient } from "@/lib/catalog-events";
import { CLIENT_ID } from "@/lib/client-id";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import {
  copyMcpServerDefinition,
  createMcpServer,
  type McpServerInput,
} from "@/lib/mcp-servers";
import type { McpServerConfig } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import {
  loadHostMcpServers,
  type McpServerSnapshot,
  mutateHostMcpServers,
} from "../store/host-settings-sync";
import { McpImportDialog } from "./mcp-import-panel";
import { McpServerDialog, type McpServerFormTarget } from "./mcp-server-form";
import { SettingsEmptyState, SettingsSectionHeader } from "./settings-shared";

type McpDialog =
  | { kind: "form"; target: McpServerFormTarget; base?: McpServerSnapshot }
  | { kind: "import" };

type Destination = { id: string; label: string };

export const McpServersSection = ({
  hostId,
  onHostChange,
}: {
  hostId: string;
  onHostChange: (id: string) => void;
}) => {
  const hosts = useIdeStore((s) => s.hosts);
  const destinations = [
    { id: LOCAL_HOST_ID, label: getClientPlatform().homeLabel },
    ...useHostChoices(),
  ].filter(
    (d) => d.id !== hostId && (d.id === LOCAL_HOST_ID || hosts[d.id]?.loaded),
  );
  const [copy, setCopy] = useState<{ id: string; server: McpServerConfig }>();
  useEffect(() => {
    if (copy && hostId !== copy.id) setCopy(undefined);
  }, [copy, hostId]);
  return (
    <HostServers
      key={hostId}
      hostId={hostId}
      destinations={destinations}
      copy={copy?.id === hostId ? copy.server : undefined}
      onCopy={(id, server) => {
        setCopy({ id, server: copyMcpServerDefinition(server) });
        onHostChange(id);
      }}
    />
  );
};

function HostServers({
  hostId,
  destinations,
  copy,
  onCopy,
}: {
  hostId: string;
  destinations: Destination[];
  copy?: McpServerConfig;
  onCopy: (id: string, server: McpServerConfig) => void;
}) {
  const settingsT = useTranslations("settings");
  const commonT = useTranslations("common");
  const [loaded, setLoaded] = useState<McpServerSnapshot | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    void revision;
    if (saving) return;
    let latest = 0;
    const controller = new AbortController();
    const load = () => {
      const request = ++latest;
      void loadHostMcpServers(hostId, { signal: controller.signal })
        .then((servers) => {
          if (!controller.signal.aborted && request === latest)
            setLoaded(servers);
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted && request === latest)
            setError(String(cause));
        });
    };
    load();
    const events = getCatalogEventsClient(hostId);
    const stopEvent = events.onEvent((event) => {
      if (event.kind === "hostSettings" && event.origin !== CLIENT_ID) load();
    });
    const stopReset = events.onReset(load);
    return () => {
      controller.abort();
      stopEvent();
      stopReset();
    };
  }, [hostId, revision, saving]);
  const activeProjectPath = useIdeStore(
    (s) =>
      s.projects.find(
        (project) =>
          project.id === s.activeProjectId &&
          getProjectHostId(project) === hostId,
      )?.path ?? null,
  );
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<McpDialog | null>(
    copy ? { kind: "form", target: "new" } : null,
  );
  const [initial, setInitial] = useState(copy);
  const closeDialog = () => {
    setDialog(null);
    setInitial(undefined);
  };
  if (!loaded)
    return error ? (
      <div role="alert">
        {error}{" "}
        <Button
          variant="outline"
          size="sm"
          onClick={() => refresh((v) => v + 1)}
        >
          {commonT("refresh")}
        </Button>
      </div>
    ) : (
      <p>{commonT("loading")}</p>
    );
  const servers = loaded.servers;

  const existingNames = servers.map((server) => server.name);

  const updateServers = (
    updater: (servers: McpServerConfig[]) => McpServerConfig[],
  ) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    // A catalog event may refresh the list while an edit dialog is open.
    const base = (dialog?.kind === "form" && dialog.base) || loaded;
    void mutateHostMcpServers(hostId, base, updater)
      .then((outcome) => {
        setLoaded(outcome);
        if (outcome.status === "conflict") {
          // Reopen a changed server from the refreshed list before editing
          // again. Never silently rebase stale form fields onto newer secrets.
          if (dialog?.kind === "form" && dialog.base) {
            const original = dialog.target;
            const current =
              original !== "new" &&
              outcome.servers.find((s) => s.id === original.id);
            if (JSON.stringify(current) === JSON.stringify(original)) {
              setDialog((open) =>
                open === dialog ? { ...dialog, base: outcome } : open,
              );
            } else {
              closeDialog();
            }
          }
          setError(settingsT("mcpChanged"));
          return;
        }
        closeDialog();
      })
      .catch((cause: unknown) => setError(String(cause)))
      .finally(() => setSaving(false));
  };

  const handleSubmit = (target: McpServerFormTarget, input: McpServerInput) => {
    if (target !== "new") {
      updateServers((current) =>
        current.map((server) =>
          server.id === target.id ? { ...server, ...input } : server,
        ),
      );
    } else {
      updateServers((current) => [...current, createMcpServer(input)]);
    }
  };

  const handleImport = (inputs: McpServerInput[]) => {
    updateServers((current) => {
      const names = new Set(current.map((server) => server.name));
      const added = inputs
        .filter((input) => !names.has(input.name))
        .map((input) => createMcpServer(input));
      return [...current, ...added];
    });
  };

  const handleDelete = (server: McpServerConfig) => {
    if (pendingDeleteId !== server.id) {
      setPendingDeleteId(server.id);
      return;
    }
    updateServers((current) =>
      current.filter((candidate) => candidate.id !== server.id),
    );
    setPendingDeleteId(null);
  };

  return (
    <fieldset disabled={saving} className="min-w-0 space-y-4">
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <SettingsSectionHeader
        title={settingsT("mcpServers")}
        description={settingsT("mcpServersDescription")}
      >
        <Button
          onClick={() => setDialog({ kind: "import" })}
          size="sm"
          type="button"
          variant="outline"
        >
          <Download className="size-4" />
          {settingsT("mcpImport")}
        </Button>
        <Button
          onClick={() => setDialog({ kind: "form", target: "new" })}
          size="sm"
          type="button"
        >
          <Plus className="size-4" />
          {settingsT("mcpAddServer")}
        </Button>
      </SettingsSectionHeader>

      {servers.length === 0 ? (
        <SettingsEmptyState>{settingsT("mcpNoServers")}</SettingsEmptyState>
      ) : (
        <div className="overflow-hidden rounded-md border bg-white dark:bg-surface-950">
          <Table>
            <TableBody>
              {servers.map((server) => (
                <TableRow key={server.id}>
                  <TableCell className="w-24">
                    <Switch
                      aria-label={settingsT("mcpEnabled")}
                      checked={server.enabled}
                      onCheckedChange={(checked) =>
                        updateServers((current) =>
                          current.map((candidate) =>
                            candidate.id === server.id
                              ? { ...candidate, enabled: checked }
                              : candidate,
                          ),
                        )
                      }
                    />
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-sm">{server.name}</span>
                      <Badge variant="outline">{server.transport}</Badge>
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className="flex items-center justify-end gap-1">
                      {destinations.length > 0 && (
                        <Select
                          value={null}
                          onValueChange={(id) => {
                            if (id) onCopy(id, server);
                          }}
                        >
                          <SelectTrigger
                            aria-label={settingsT("mcpCopy")}
                            size="sm"
                          >
                            <SelectValue placeholder={settingsT("mcpCopy")} />
                          </SelectTrigger>
                          <SelectContent>
                            {destinations.map((d) => (
                              <SelectItem key={d.id} value={d.id}>
                                {d.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      )}
                      <Button
                        aria-label={commonT("edit")}
                        className="text-muted-foreground hover:text-foreground"
                        onClick={() =>
                          setDialog({
                            kind: "form",
                            target: server,
                            base: loaded,
                          })
                        }
                        size="icon-sm"
                        type="button"
                        variant="ghost"
                      >
                        <Pencil className="size-4" />
                      </Button>
                      <Button
                        aria-label={commonT("delete")}
                        className={
                          pendingDeleteId === server.id
                            ? undefined
                            : "text-muted-foreground hover:text-foreground"
                        }
                        onBlur={() =>
                          setPendingDeleteId((current) =>
                            current === server.id ? null : current,
                          )
                        }
                        onClick={() => handleDelete(server)}
                        size={pendingDeleteId === server.id ? "sm" : "icon-sm"}
                        type="button"
                        variant={
                          pendingDeleteId === server.id
                            ? "destructive"
                            : "ghost"
                        }
                      >
                        {pendingDeleteId === server.id ? (
                          settingsT("mcpDeleteConfirm")
                        ) : (
                          <Trash2 className="size-4" />
                        )}
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {dialog?.kind === "form" ? (
        <McpServerDialog
          initial={initial}
          error={error}
          saving={saving}
          existingNames={existingNames}
          key={dialog.target === "new" ? "new" : dialog.target.id}
          onCancel={closeDialog}
          onSubmit={(input) => handleSubmit(dialog.target, input)}
          target={dialog.target}
        />
      ) : null}
      {dialog?.kind === "import" ? (
        <McpImportDialog
          saveError={error}
          saving={saving}
          hostId={hostId}
          existingNames={existingNames}
          onCancel={closeDialog}
          onImport={handleImport}
          projectPath={activeProjectPath}
        />
      ) : null}
    </fieldset>
  );
}
