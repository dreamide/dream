import type { ReactNode } from "react";
import { Empty, EmptyDescription } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { cn } from "@/lib/utils";

export const formatDeletedDate = (value: string) => {
  const timestamp = Date.parse(value);
  if (Number.isNaN(timestamp)) {
    return "";
  }

  return new Date(timestamp).toLocaleString();
};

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
  description?: string;
  detail?: string;
  children?: ReactNode;
}) => (
  <div className="flex shrink-0 items-center gap-3">
    <div className="min-w-0 flex-1 space-y-1 wrap-anywhere">
      <h3 className="font-medium text-base">{title}</h3>
      {description && (
        <p className="text-muted-foreground text-sm">{description}</p>
      )}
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
  label?: ReactNode;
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
  disabled,
  description,
  label,
  onCheckedChange,
}: {
  checked: boolean;
  disabled?: boolean;
  description: string;
  label: string;
  onCheckedChange: (checked: boolean) => void;
}) => (
  <SettingsControlRow
    controlClassName="w-auto @2xl:w-auto"
    description={description}
    label={label}
  >
    <Switch
      aria-label={label}
      disabled={disabled}
      checked={checked}
      onCheckedChange={onCheckedChange}
    />
  </SettingsControlRow>
);
