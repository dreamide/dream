// Where a Bot runs, and whether its schedules fire once the user quits:
// on this computer they need Dream (in the tray when its window is closed)
// or a `dream-host` the user runs; on an SSH host or a paired host they fire
// there while its host runs, whatever this window does.
import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { hasDesktopApi } from "@/lib/electron";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { useHostChoices } from "../ssh/use-host-choices";

export type BotWhere =
  | { kind: "desktop" }
  | { kind: "served" }
  | { kind: "ssh"; label: string }
  | { kind: "paired"; label: string };

/** Where a Bot on `hostId` runs, as this window sees it. */
export const botWhereOf = (
  hostId: string,
  hosts: { id: string; label: string; target: string }[],
  desktop: boolean,
): BotWhere => {
  if (hostId === LOCAL_HOST_ID)
    return desktop ? { kind: "desktop" } : { kind: "served" };
  const host = hosts.find((item) => item.id === hostId);
  const label = host?.label ?? hostId;
  return host?.target ? { kind: "ssh", label } : { kind: "paired", label };
};

export const BotWhereNote = ({ hostId }: { hostId: string }) => {
  const t = useTranslations("bots");
  const where = botWhereOf(hostId, useHostChoices(), hasDesktopApi());
  const text =
    where.kind === "desktop"
      ? t("whereDesktop")
      : where.kind === "served"
        ? t("whereServed")
        : where.kind === "ssh"
          ? t("whereSsh", { host: where.label })
          : t("wherePaired", { host: where.label });
  return (
    <p className="flex items-start gap-2 text-muted-foreground text-xs">
      <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span>{text}</span>
    </p>
  );
};
