import { Check, ChevronRight, CircleArrowUp } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { extractCliVersion, isCliUpdateAvailable } from "@/lib/cli-version";
import { cn } from "@/lib/utils";
import type { CliUpgradeResult } from "../ide-types";

export const formatDeletedDate = (value: string) => {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return "";
  }

  return new Date(timestamp).toLocaleString();
};

export const ProviderStatusCard = ({
  action,
  children,
  enabled,
  error,
  icon,
  installed,
  label,
  latestVersion,
  logoSrc,
  loading,
  onEnabledChange,
  onUpgrade,
  runtimeLabel,
  summary,
  upgrading = false,
  version,
}: {
  action?: ReactNode;
  children?: ReactNode;
  enabled: boolean;
  error: string | null;
  icon?: ReactNode;
  installed: boolean;
  label: string;
  latestVersion?: string | null;
  logoSrc?: string;
  loading: boolean;
  onEnabledChange: (enabled: boolean) => void;
  onUpgrade?: () => Promise<CliUpgradeResult>;
  runtimeLabel: string;
  summary: ReactNode;
  upgrading?: boolean;
  version: string | null;
}) => {
  const uiT = useTranslations("ui");
  const [expanded, setExpanded] = useState(!summary);
  const canExpand = installed && enabled;
  const displayVersion = extractCliVersion(version);
  const updateVersion =
    enabled &&
    installed &&
    latestVersion &&
    isCliUpdateAvailable(version, latestVersion)
      ? latestVersion
      : null;
  const statusMessage =
    error || (!loading && !installed ? uiT("cliNotDetected") : null);

  const handleUpgrade = async () => {
    if (!onUpgrade) {
      return;
    }

    const result = await onUpgrade();
    if (result.status === "updated") {
      toast.success(
        result.version
          ? uiT("cliUpdated", { cli: runtimeLabel, version: result.version })
          : uiT("cliUpdatedNoVersion", { cli: runtimeLabel }),
      );
    } else if (result.status === "unchanged") {
      toast.warning(uiT("cliUpdateUnchanged", { cli: runtimeLabel }));
    } else {
      toast.error(uiT("cliUpdateFailed", { cli: runtimeLabel }), {
        description: (
          <span className="whitespace-pre-line font-mono text-xs">
            {result.error}
          </span>
        ),
      });
    }
  };

  const title = (
    <span className="flex items-center gap-2 font-medium text-sm">
      {icon ??
        (logoSrc ? (
          <img
            alt=""
            aria-hidden="true"
            className="size-4 shrink-0 dark:invert"
            src={logoSrc}
          />
        ) : null)}
      {label}
    </span>
  );

  return (
    <Collapsible
      className="rounded-lg border border-surface-200 bg-white p-4 dark:border-surface-800 dark:bg-surface-950"
      onOpenChange={setExpanded}
      open={canExpand && expanded}
    >
      <div className="relative flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          {canExpand ? (
            <CollapsibleTrigger className="group flex cursor-pointer items-center gap-1.5 rounded-sm outline-none after:absolute after:inset-0 focus-visible:ring-2 focus-visible:ring-ring">
              {title}
              <ChevronRight
                aria-hidden
                className="size-4 text-muted-foreground transition-transform group-hover:text-foreground group-aria-expanded:rotate-90"
              />
            </CollapsibleTrigger>
          ) : (
            title
          )}
          <p className="flex flex-wrap items-center gap-2 text-muted-foreground text-sm">
            {runtimeLabel}
            {displayVersion ? (
              <span className="rounded-full border border-surface-200 dark:border-surface-800 bg-surface-50 dark:bg-surface-900 px-2 py-0.5 font-mono text-[11px] text-muted-foreground leading-none">
                {displayVersion}
              </span>
            ) : null}
            {updateVersion && onUpgrade ? (
              <Button
                // The border and pointer make it read as a button rather than a
                // status badge; on hover only the border brightens. While
                // updating it is unclickable but keeps full color: the spinner
                // is the only sign the update is running.
                className="relative cursor-pointer border-primary-border hover:border-primary hover:bg-primary-surface disabled:opacity-100"
                disabled={upgrading}
                onClick={() => void handleUpgrade()}
                size={upgrading ? "icon-xs" : "xs"}
                type="button"
                variant="accent-subtle"
              >
                {upgrading ? (
                  <Spinner className="size-3" />
                ) : (
                  <>
                    <CircleArrowUp aria-hidden="true" />
                    {uiT("cliUpdateAvailable", { version: updateVersion })}
                  </>
                )}
              </Button>
            ) : null}
          </p>
        </div>
        <div className="relative flex shrink-0 items-center gap-2">
          <div className="flex size-6 items-center justify-center">
            {loading ? <Spinner className="size-3.5" /> : action}
          </div>
          <Switch
            aria-label={uiT("enableProvider", { provider: label })}
            checked={enabled}
            onCheckedChange={onEnabledChange}
            title={uiT("enableProvider", { provider: label })}
          />
        </div>
      </div>

      {statusMessage ? (
        <p className="mt-3 rounded-md border border-destructive-border bg-destructive-surface px-3 py-2 text-destructive text-sm dark:border-destructive-border-strong dark:bg-destructive-surface dark:text-destructive-muted">
          {statusMessage}
        </p>
      ) : null}

      {canExpand && !expanded ? summary : null}
      <CollapsibleContent className="mt-4 max-h-[min(34vh,22rem)] overflow-y-auto pr-1">
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
};

export const ProviderModelRow = ({
  label,
  onSelectedChange,
  selected,
}: {
  label: string;
  onSelectedChange: (selected: boolean) => void;
  selected: boolean;
}) => (
  <button
    aria-pressed={selected}
    className="flex h-9 w-full cursor-pointer items-center justify-between gap-3 rounded-md bg-muted/50 px-3 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-3 focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500"
    onClick={() => onSelectedChange(!selected)}
    type="button"
  >
    <span
      className={cn(
        "truncate text-sm",
        selected ? "text-foreground" : "text-muted-foreground",
      )}
    >
      {label}
    </span>
    {selected ? (
      <Check
        aria-hidden="true"
        className="size-4 shrink-0 text-accent-primary"
      />
    ) : null}
  </button>
);

export const SettingsEmptyState = ({ children }: { children: ReactNode }) => (
  <Empty className="min-h-[200px] border border-surface-200 p-4 dark:border-surface-800">
    <EmptyDescription>{children}</EmptyDescription>
  </Empty>
);

export const SettingsSectionHeader = ({
  title,
  description,
  detail,
  children,
}: {
  title: ReactNode;
  description: string;
  detail?: string;
  children?: ReactNode;
}) => (
  <div className="flex shrink-0 items-center gap-3">
    <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
      <h3 className="font-medium text-base">{title}</h3>
      <p className="text-muted-foreground text-sm">{description}</p>
      {detail && <p className="text-muted-foreground text-xs">{detail}</p>}
    </div>
    {children && (
      <div className="flex max-w-[65%] shrink-0 flex-wrap items-center justify-end gap-2">
        {children}
      </div>
    )}
  </div>
);

export const SettingsGroup = ({
  children,
  label,
}: {
  children: ReactNode;
  label?: string;
}) => (
  <section>
    {label ? (
      <h3 className="px-4 pb-2 text-muted-foreground text-sm">{label}</h3>
    ) : null}
    <div className="divide-y divide-surface-200 overflow-hidden rounded-xl border border-surface-200 bg-white dark:divide-surface-800 dark:border-surface-800 dark:bg-surface-950">
      {children}
    </div>
  </section>
);

export const SettingsControlRow = ({
  children,
  controlClassName,
  description,
  label,
}: {
  children: ReactNode;
  controlClassName?: string;
  description: ReactNode;
  label: string;
}) => (
  <div className="flex flex-col gap-3 px-4 py-3 @2xl:flex-row @2xl:items-center @2xl:justify-between @2xl:gap-6">
    <div className="min-w-0 space-y-0.5">
      <Label className="font-medium text-sm">{label}</Label>
      <div className="text-muted-foreground text-sm">{description}</div>
    </div>
    <div
      className={cn(
        "flex w-full justify-start @2xl:w-72 @2xl:shrink-0 @2xl:justify-end",
        controlClassName,
      )}
    >
      {children}
    </div>
  </div>
);

export const SettingsSwitchRow = ({
  checked,
  description,
  label,
  onCheckedChange,
}: {
  checked: boolean;
  description: string;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}) => (
  <SettingsControlRow
    controlClassName="w-auto @2xl:w-auto"
    description={description}
    label={label}
  >
    <Switch checked={checked} onCheckedChange={onCheckedChange} />
  </SettingsControlRow>
);
