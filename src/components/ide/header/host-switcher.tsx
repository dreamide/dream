import {
  Check,
  ChevronDown,
  Globe,
  Monitor,
  Plus,
  Settings,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getDesktopApi } from "@/lib/electron";
import { hostLabel, useHostPicker } from "../connection/host-picker";
import { useIdeStore } from "../ide-store";

export function HostSwitcher() {
  const t = useTranslations("settings");
  const picker = useHostPicker();
  const origin = getDesktopApi()?.externalOrigin;
  const ready = useIdeStore((s) => s.appReady);
  if (!picker || !ready) return null;
  const host = picker.hosts.find((entry) => entry.origin === origin);
  const label = host ? hostLabel(host) : origin || t("localHost");
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            size="sm"
            variant="ghost"
            className="max-w-40 shrink-0 [-webkit-app-region:no-drag]"
            title={origin || label}
            aria-label={`${t("host")} · ${label}`}
          />
        }
      >
        {origin ? <Globe /> : <Monitor />}
        {(origin || picker.hosts.length > 0) && (
          <span className="min-w-0 truncate">{label}</span>
        )}
        <ChevronDown className="size-3 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-64 [-webkit-app-region:no-drag]"
      >
        <DropdownMenuItem
          onClick={() => {
            if (origin) picker.connect();
          }}
        >
          <Monitor />
          {t("localHost")}
          {!origin && <Check className="ml-auto" />}
        </DropdownMenuItem>
        {picker.hosts.map((entry) => (
          <DropdownMenuItem
            key={entry.origin}
            title={entry.origin}
            onClick={() => {
              if (entry.origin !== origin) picker.connect(entry);
            }}
          >
            <Globe />
            <div className="min-w-0 flex-1">
              <div className="truncate">{hostLabel(entry)}</div>
              {entry.name && (
                <div className="truncate text-muted-foreground text-xs">
                  {new URL(entry.origin).host}
                </div>
              )}
            </div>
            {entry.origin === origin && <Check />}
          </DropdownMenuItem>
        ))}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => picker.edit()}>
          <Plus />
          {t("addHost")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onClick={() => {
            const state = useIdeStore.getState();
            state.setSettingsSection("advanced");
            state.setSettingsOpen(true);
          }}
        >
          <Settings />
          {t("connections")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
