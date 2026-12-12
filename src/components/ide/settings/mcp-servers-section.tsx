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
import { apiClient } from "@/lib/api-client";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { createMcpServer, type McpServerInput } from "@/lib/mcp-servers";
import type { McpServerConfig } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { useHostChoices } from "../ssh/use-host-choices";
import { settingsServers } from "../store/host-settings-sync";
import { McpImportDialog } from "./mcp-import-panel";
import { McpServerDialog, type McpServerFormTarget } from "./mcp-server-form";

type McpDialog =
  | { kind: "form"; target: McpServerFormTarget }
  | { kind: "import" };

type Destination = { id: string; label: string };

// Never copy tokens, command arguments, signed paths or URL credentials.
function copyDefinition(server: McpServerConfig): McpServerConfig {
  const keys = (record: Record<string, string>) =>
    Object.fromEntries(Object.keys(record).map((key) => [key, ""]));
  let url = "";
  if (server.url) {
    try {
      const parsed = new URL(server.url);
      if (["https:", "http:"].includes(parsed.protocol)) url = parsed.origin;
    } catch {
      /* Enter the URL on the destination. */
    }
  }
  return {
    id: "",
    createdAt: "",
    name: server.name,
    transport: server.transport,
    enabled: false,
    command: server.command.trim().split(/\s/)[0],
    args: [],
    url,
    headers: keys(server.headers),
    env: keys(server.env),
  };
}

export const McpServersSection = () => {
  const platform = getClientPlatform();
  const choices = useHostChoices();
  const hosts = useIdeStore((s) => s.hosts);
  const activeHost = useIdeStore((s) => s.activeHostId);
  const [selection, select] = useState<{ id: string; copy?: McpServerConfig }>({
    id: activeHost,
  });
  const destinations: Destination[] = [
    { id: LOCAL_HOST_ID, label: platform.homeLabel },
    ...choices.filter((choice) => hosts[choice.id]?.loaded),
  ];
  const selected =
    destinations.find((d) => d.id === selection.id) ?? destinations[0];
  const t = useTranslations("settings");
  return (
    <div className="space-y-4">
      <Select
        value={selected.id}
        onValueChange={(id) => {
          if (id) select({ id });
        }}
      >
        <SelectTrigger aria-label={t("mcpHost")}>
          <SelectValue>{selected.label}</SelectValue>
        </SelectTrigger>
        <SelectContent>
          {destinations.map((d) => (
            <SelectItem key={d.id} value={d.id}>
              {d.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <HostServers
        key={selected.id}
        hostId={selected.id}
        destinations={destinations.filter((d) => d.id !== selected.id)}
        copy={selected.id === selection.id ? selection.copy : undefined}
        onCopy={(id, server) => select({ id, copy: copyDefinition(server) })}
      />
    </div>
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
  const [loaded, setLoaded] = useState<McpServerConfig[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [revision, refresh] = useState(0);
  useEffect(() => {
    void revision;
    let current = true;
    setError(null);
    void apiClient
      .hostSettings({}, { hostId })
      .then((response) => {
        if (current) setLoaded(settingsServers(response.mcpServers));
      })
      .catch((cause: unknown) => {
        if (current) setError(String(cause));
      });
    return () => {
      current = false;
    };
  }, [hostId, revision]);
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
  const servers = loaded;

  const existingNames = servers.map((server) => server.name);

  const updateServers = (
    updater: (servers: McpServerConfig[]) => McpServerConfig[],
  ) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    void apiClient
      .hostSettings({}, { hostId })
      .then(async (current) => {
        if (
          JSON.stringify(settingsServers(current.mcpServers)) !==
          JSON.stringify(servers)
        ) {
          setLoaded(settingsServers(current.mcpServers));
          setError(settingsT("mcpChanged"));
          return;
        }
        const result = await apiClient.updateHostSettings(
          { mcpServers: updater(servers) },
          { hostId },
        );
        setLoaded(settingsServers(result.mcpServers));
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
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <h3 className="font-medium text-base">{settingsT("mcpServers")}</h3>
          <p className="text-muted-foreground text-sm">
            {settingsT("mcpServersDescription")}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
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
        </div>
      </div>

      {servers.length === 0 ? (
        <div className="flex min-h-[200px] items-center justify-center rounded-md border border-dashed">
          <p className="text-muted-foreground text-sm">
            {settingsT("mcpNoServers")}
          </p>
        </div>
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
                          setDialog({ kind: "form", target: server })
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
