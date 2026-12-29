import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  ChartNoAxesColumn,
  ExternalLink,
  Minimize2,
  RotateCw,
  X,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { isProviderEnabled } from "@/lib/ide-defaults";
import { cn } from "@/lib/utils";
import type { AiProvider } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { PROVIDER_PRESENTATION, ProviderIcon } from "../provider-presentation";
import { UsageLimits } from "../usage-limits";
import { WorkspaceNavButton } from "./nav-button";
import { openUsageWindow } from "./usage-window";

// Every workspace trigger targets the same dialog, even across project switches.
const usageHandle = DialogPrimitive.createHandle();

const PROVIDER_ORDER: AiProvider[] = [
  "anthropic",
  "openai",
  "opencode",
  "grok",
  "antigravity",
];

function UsageOverview({
  popup,
  onClose,
  onMove,
}: {
  popup: Window | null;
  onClose: () => void;
  onMove: (popup: Window | null) => void;
}) {
  const t = useTranslations();
  const dialogRef = useRef<HTMLDivElement>(null);
  const isElectron = useIdeStore((state) => state.isElectron);
  const settings = useIdeStore((state) => state.settings);
  const models = useIdeStore((state) => state.providerModels);
  const plans = useIdeStore((state) => state.planUsage);
  const connected = useIdeStore((state) => state.homeCatalog.loaded);
  const refreshing = useIdeStore((state) => state.refreshingPlans);
  const isRefreshing = refreshing.size > 0;
  const refreshPlanUsage = useIdeStore((state) => state.refreshPlanUsage);
  const enabled = PROVIDER_ORDER.filter((id) =>
    isProviderEnabled(id, settings),
  );
  // The installed list resets on reconnect and may arrive after usage on boot.
  const providers = enabled.filter(
    (id) =>
      models[id].installed ||
      ((!models.fetchedAt || models[id].loading || models[id].error) &&
        plans[id]?.limits?.length),
  );
  const columns = Math.max(1, Math.ceil(Math.sqrt(providers.length)));
  const width = columns * 380 + (columns - 1) * 14 + 36;
  const moveLabel = popup ? t("usage.reattach") : t("usage.detach");
  const frameless = Boolean(popup && isElectron);
  const Title = popup ? "h1" : DialogTitle;
  const content = (
    <>
      <DialogHeader
        className={cn(
          "flex-row items-center justify-between",
          frameless &&
            "-mx-4 -mt-4 -mb-2 select-none px-4 pt-4 pb-2 [-webkit-app-region:drag]",
        )}
      >
        <Title className="font-medium text-base leading-6">
          {t("usage.title")}
        </Title>
        <div
          className={cn(
            "flex items-center gap-1 text-muted-foreground",
            frameless && "[-webkit-app-region:no-drag]",
          )}
        >
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={t("common.refresh")}
            title={t("common.refresh")}
            aria-busy={isRefreshing}
            disabled={!connected || !providers.length || isRefreshing}
            onClick={() => {
              for (const id of providers)
                void refreshPlanUsage(id, { force: true });
            }}
          >
            {isRefreshing ? (
              <Spinner className="size-3.5" />
            ) : (
              <RotateCw className="size-3.5" />
            )}
          </Button>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={moveLabel}
            title={moveLabel}
            onClick={() => {
              if (popup) {
                onMove(null);
                window.focus();
                return;
              }
              if (!dialogRef.current) return;
              const child = openUsageWindow(dialogRef.current);
              if (child) onMove(child);
            }}
          >
            {popup ? (
              <Minimize2 className="size-3.5" />
            ) : (
              <ExternalLink className="size-3.5" />
            )}
          </Button>
          {!popup ? (
            <DialogClose
              render={<Button size="icon-xs" variant="ghost" />}
              aria-label={t("common.close")}
              title={t("common.close")}
            >
              <X className="size-4" />
            </DialogClose>
          ) : frameless ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={t("common.close")}
              title={t("common.close")}
              onClick={onClose}
            >
              <X className="size-4" />
            </Button>
          ) : null}
        </div>
      </DialogHeader>
      {providers.length ? (
        <div className="-mr-3 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,380px),1fr))] content-start gap-3.5 overflow-y-auto overscroll-contain pr-3">
          {providers.map((id) => (
            <section
              key={id}
              className="min-w-0 rounded-lg border border-surface-200 bg-white p-3 text-surface-700 dark:border-[#2e303a] dark:bg-[#1e1f27] dark:text-[#9ca3af]"
            >
              <h3 className="mb-2.5 flex items-center gap-2 font-semibold text-[14px] text-foreground dark:text-[#f3f4f6]">
                <ProviderIcon
                  provider={id}
                  aria-hidden
                  className="size-4 shrink-0"
                />
                {PROVIDER_PRESENTATION[id].usageLabel}
                {refreshing.has(id) && (
                  <Spinner className="ml-auto size-3.5 shrink-0 text-muted-foreground" />
                )}
              </h3>
              <UsageLimits provider={id} surface="overview" />
            </section>
          ))}
        </div>
      ) : enabled.some((id) => models[id].loading) ? (
        <Spinner className="mx-auto my-2" />
      ) : (
        <p className="text-muted-foreground text-xs">
          {t("usage.noProviders")}
        </p>
      )}
    </>
  );

  if (popup) {
    return createPortal(
      <main className="grid h-screen grid-rows-[auto_minmax(0,1fr)] gap-3.5 overflow-hidden bg-surface-50 p-4 leading-normal dark:bg-[#16171d]">
        {content}
      </main>,
      popup.document.body,
    );
  }
  return (
    <DialogContent
      ref={dialogRef}
      className="max-h-[calc(100vh-2rem)] max-w-[calc(100vw-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-3.5 bg-surface-50 p-4 leading-normal sm:max-w-[calc(100vw-2rem)] dark:border-[#2e303a] dark:bg-[#16171d]"
      style={{ width }}
    >
      {content}
    </DialogContent>
  );
}

export function UsageButton() {
  const t = useTranslations("usage");
  return (
    <DialogTrigger
      handle={usageHandle}
      render={<WorkspaceNavButton title={t("title")} />}
    >
      <ChartNoAxesColumn className="size-4" />
    </DialogTrigger>
  );
}

export function UsageDialog() {
  const t = useTranslations("usage");
  const [view, setView] = useState<"closed" | "dialog" | Window>("closed");
  const popup = typeof view === "string" ? null : view;

  useEffect(() => {
    if (!popup) return;
    const onClose = () => setView("closed");
    const close = () => popup.close();
    popup.addEventListener("pagehide", onClose);
    window.addEventListener("pagehide", close);
    return () => {
      popup.removeEventListener("pagehide", onClose);
      window.removeEventListener("pagehide", close);
      close();
    };
  }, [popup]);

  useEffect(() => {
    if (popup) popup.document.title = t("title");
  }, [popup, t]);

  return (
    <Dialog
      handle={usageHandle}
      open={view === "dialog"}
      onOpenChange={(open, details) => {
        if (popup && !popup.closed) {
          details.cancel();
          if (open) popup.focus();
          return;
        }
        setView(open ? "dialog" : "closed");
      }}
    >
      {view !== "closed" && (
        <UsageOverview
          popup={popup}
          onClose={() => setView("closed")}
          onMove={(child) => setView(child ?? "dialog")}
        />
      )}
    </Dialog>
  );
}
