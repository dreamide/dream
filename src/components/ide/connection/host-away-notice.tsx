import { PlugZap, WifiOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { Shimmer } from "@/components/ai-elements/shimmer";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { connectionRecovery } from "@/lib/connections/runtime";
import { useConnectionState } from "@/lib/connections/use-connection-state";
import { getDesktopApi } from "@/lib/electron";
import { useIdeStore } from "../ide-store";
import { awayHost, type HostAway } from "./host-away";

/** `project`'s host while it is away (see isHostAway), or null. */
export const useHostAway = (
  project: object | null | undefined,
): HostAway | null => {
  const homeCatalog = useIdeStore((state) => state.homeCatalog);
  const home = useConnectionState();
  return project ? awayHost({ homeCatalog }, home) : null;
};

/**
 * Above the composer while the project's host is away: connecting or
 * reconnecting (it comes back by itself), or not connected with a way to
 * connect again. Sending waits for the host.
 */
export const HostAwayNotice = ({ away }: { away: HostAway }) => {
  const t = useTranslations("hostConnection");
  const settings = useTranslations("settings");
  const home = useConnectionState();
  const desktop = getDesktopApi();
  const origin = desktop?.externalOrigin;
  const pending = away.state === "connecting" || away.state === "reconnecting";
  // Connected with the catalog still loading reads as connecting.
  const loading = away.state === "connected";
  const canReconnect =
    !pending &&
    !loading &&
    home.status !== "unauthorized" &&
    home.status !== "incompatible";

  return (
    <div className="shrink-0 px-2 pb-1">
      <div
        className="mx-auto flex w-full max-w-[700px] items-center gap-2 rounded-md border bg-muted/50 px-3 py-2 text-muted-foreground text-sm"
        role="status"
      >
        {pending || loading ? (
          <Spinner className="size-4 shrink-0" />
        ) : (
          <WifiOff className="size-4 shrink-0" />
        )}
        <span className="min-w-0 flex-1 break-words">
          {away.state === "reconnecting" ? (
            t("reconnectingTo", { host: away.label })
          ) : pending || loading ? (
            <Shimmer as="span">
              {t("connectingTo", { host: away.label })}
            </Shimmer>
          ) : (
            t("disconnectedFrom", { host: away.label })
          )}
          {!pending && !loading && away.error ? ` ${away.error}` : null}
        </span>
        {(home.status === "unauthorized" || home.status === "incompatible") &&
          desktop &&
          origin && (
            <Button
              className="shrink-0"
              onClick={() => {
                const store = useIdeStore.getState();
                store.setSettingsSection("connections");
                store.setSettingsOpen(true);
              }}
              size="sm"
              variant="outline"
            >
              {settings("connectHost")}
            </Button>
          )}
        {canReconnect && (
          <Button
            className="shrink-0"
            onClick={() => void connectionRecovery.replace()}
            size="sm"
            variant="outline"
          >
            <PlugZap className="size-3.5" />
            {t("reconnect")}
          </Button>
        )}
      </div>
    </div>
  );
};
