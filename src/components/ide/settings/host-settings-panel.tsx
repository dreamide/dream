import { Monitor, Server } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { useIdeStore } from "../ide-store";
import { HostAwayNotice, useHostAway } from "../ssh/host-away-notice";
import { useHostChoices } from "../ssh/use-host-choices";
import { McpServersSection } from "./mcp-servers-section";
import { ProviderPreferences } from "./provider-preferences";

export function HostSettingsPanel({
  hostId,
  onHostChange,
  section,
}: {
  hostId: string;
  onHostChange: (hostId: string) => void;
  section: "providers" | "mcp";
}) {
  const settingsT = useTranslations("settings");
  const homeLabel = getClientPlatform().homeLabel;
  const hosts = useIdeStore((s) => s.hosts);
  const destinations = [
    { id: LOCAL_HOST_ID, label: homeLabel },
    ...useHostChoices(),
  ];
  const away = useHostAway({ hostId });
  const label = destinations.find((d) => d.id === hostId)?.label ?? hostId;
  const Icon = hostId === LOCAL_HOST_ID ? Monitor : Server;
  return (
    <>
      <div className="flex items-center gap-3 border-b pb-4">
        <span className="text-muted-foreground text-sm">
          {settingsT("mcpHost")}
        </span>
        <Select
          value={hostId}
          onValueChange={(id) => {
            if (id) onHostChange(id);
          }}
        >
          <SelectTrigger
            aria-label={settingsT("mcpHost")}
            className="w-full max-w-xs"
          >
            <SelectValue>
              <span className="flex min-w-0 items-center gap-2">
                <Icon className="size-4 shrink-0" />
                <span className="truncate">{label}</span>
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {destinations.map((d) => (
              <SelectItem key={d.id} value={d.id}>
                {d.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {away ? (
        <HostAwayNotice away={away} />
      ) : section === "providers" ? (
        <ProviderPreferences
          key={hostId}
          hostId={hostId}
          homeLabel={homeLabel}
        />
      ) : (
        <McpServersSection
          hostId={hostId}
          onHostChange={onHostChange}
          destinations={destinations.filter(
            (d) =>
              d.id !== hostId &&
              (d.id === LOCAL_HOST_ID || hosts[d.id]?.loaded),
          )}
        />
      )}
    </>
  );
}
