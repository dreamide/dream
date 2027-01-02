import { Globe, Lock, Monitor } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useState,
} from "react";
import { Badge } from "@/components/ui/badge";
import { apiClient } from "@/lib/api-client";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { getDesktopApi } from "@/lib/electron";
import { cn } from "@/lib/utils";
import { HostAwayNotice, useHostAway } from "../connection/host-away-notice";
import { useNamedHost } from "../connection/host-picker-context";
import { useIdeStore } from "../ide-store";
import { setHostAccess, useHostAccess } from "../store/host-access";
import { hostHasCapability } from "../store/host-capabilities";
import { isCatalogLoaded } from "../store/host-reach";
import { SettingsGroup } from "./settings-shared";

/** A heading for settings the Host keeps, naming it once there are several. */
export function HostTitle({ children }: { children: ReactNode }) {
  const t = useTranslations("settings");
  const host = useNamedHost();
  if (!host) return children;
  const Icon = host.origin ? Globe : Monitor;
  return (
    <span className="flex flex-wrap items-center gap-2">
      {children}
      <Badge
        variant="outline"
        className="max-w-60 font-normal text-muted-foreground"
        title={host.origin ?? undefined}
      >
        <Icon aria-hidden />
        <span className="truncate">
          {host.name ? t("onHost", { host: host.name }) : t("onThisComputer")}
        </span>
      </Badge>
    </span>
  );
}

/** A Host's settings on a page that also has this desktop's own. */
export function HostSettingsGroup({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  const away = useHostAway({});
  const title = <HostTitle>{label}</HostTitle>;
  if (!away) return <SettingsGroup label={title}>{children}</SettingsGroup>;
  return (
    <section>
      <h3 className="px-4 pb-2 text-muted-foreground text-sm">{title}</h3>
      <HostAwayNotice away={away} />
    </section>
  );
}

const HostReadOnlyContext = createContext(false);
/** Whether to turn off what changes the Host: refused here, or not known yet. */
export const useHostReadOnly = () => useContext(HostReadOnlyContext);

/**
 * Asks an External Host whether this device may manage it. A Host too old to
 * say, or one that fails to answer, leaves the controls on; its refusal of a
 * save then turns them off.
 */
export function HostReadOnlyProvider({ children }: { children: ReactNode }) {
  const access = useHostAccess();
  const [failed, setFailed] = useState(false);
  const connected = useConnectionState().status === "ready";
  const loaded = useIdeStore((s) => isCatalogLoaded(s));
  const asks =
    Boolean(getDesktopApi()?.externalOrigin) &&
    connected &&
    loaded &&
    hostHasCapability("host-controls");
  useEffect(() => {
    if (!asks) return;
    let live = true;
    setFailed(false);
    apiClient.hostStatus({}, { signal: AbortSignal.timeout(10000) }).then(
      ({ manager }) => {
        if (live) setHostAccess(manager ? "manage" : "view");
      },
      (error: unknown) => {
        console.warn("Unable to read this device's access.", error);
        if (!live) return;
        // An earlier answer may be from before this device was paired again.
        setHostAccess("unknown");
        setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [asks]);
  const checking = asks && access === "unknown" && !failed;
  return (
    <HostReadOnlyContext value={checking || access === "view"}>
      {children}
    </HostReadOnlyContext>
  );
}

export function HostReadOnlyNotice({ className }: { className?: string }) {
  const t = useTranslations("settings");
  if (useHostAccess() !== "view") return null;
  return (
    <p
      role="note"
      className={cn(
        "flex shrink-0 items-center gap-2 text-muted-foreground text-sm",
        className,
      )}
    >
      <Lock aria-hidden className="size-4 shrink-0" />
      {t("hostReadOnly")}
    </p>
  );
}
