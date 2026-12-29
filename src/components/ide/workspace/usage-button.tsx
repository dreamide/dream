import { ChartNoAxesColumn, RotateCw, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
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
import type { AiProvider } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { PROVIDER_PRESENTATION, ProviderIcon } from "../provider-presentation";
import { UsageLimits } from "../usage-limits";
import { WorkspaceNavButton } from "./nav-button";

const PROVIDER_ORDER: AiProvider[] = [
  "anthropic",
  "openai",
  "opencode",
  "grok",
  "antigravity",
];

function UsageDialog() {
  const t = useTranslations();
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

  return (
    <DialogContent
      className="max-h-[calc(100vh-2rem)] max-w-[calc(100vw-2rem)] grid-rows-[auto_minmax(0,1fr)] gap-3.5 bg-surface-50 p-4 leading-normal sm:max-w-[calc(100vw-2rem)] dark:border-[#2e303a] dark:bg-[#16171d]"
      style={{ width: columns * 380 + (columns - 1) * 14 + 36 }}
    >
      <DialogHeader className="flex-row items-center justify-between">
        <DialogTitle className="text-base leading-6">
          {t("usage.title")}
        </DialogTitle>
        <div className="flex items-center gap-1 text-muted-foreground">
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
          <DialogClose
            render={<Button size="icon-xs" variant="ghost" />}
            aria-label={t("common.close")}
            title={t("common.close")}
          >
            <X className="size-4" />
          </DialogClose>
        </div>
      </DialogHeader>
      {providers.length ? (
        <div className="-mr-3 grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,380px),1fr))] gap-3.5 overflow-y-auto overscroll-contain pr-3">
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
    </DialogContent>
  );
}

export function UsageButton() {
  const t = useTranslations("usage");
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger render={<WorkspaceNavButton title={t("title")} />}>
        <ChartNoAxesColumn className="size-4" />
      </DialogTrigger>
      {open && <UsageDialog />}
    </Dialog>
  );
}
