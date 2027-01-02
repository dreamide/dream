import { Check, ChevronDown, Globe, Monitor } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { hostLabel, useNamedHost } from "../connection/host-picker-context";
import { useIdeStore } from "../ide-store";

export function HostSwitcher() {
  const t = useTranslations("settings");
  const host = useNamedHost();
  const ready = useIdeStore((s) => s.appReady);
  if (!host || !ready) return null;
  const { choices, connect, origin } = host;
  const label = host.name ?? t("localHost");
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
        <span className="min-w-0 truncate">{label}</span>
        <ChevronDown className="size-3 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-max max-w-64 [-webkit-app-region:no-drag]"
      >
        <DropdownMenuItem
          onClick={() => {
            if (origin) connect();
          }}
        >
          <Monitor />
          {t("localHost")}
          <Check className={origin ? "invisible ml-auto" : "ml-auto"} />
        </DropdownMenuItem>
        {choices.map((entry) => (
          <DropdownMenuItem
            key={entry.origin}
            title={entry.origin}
            onClick={() => {
              if (entry.origin !== origin) connect(entry);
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
            <Check
              className={entry.origin === origin ? undefined : "invisible"}
            />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
