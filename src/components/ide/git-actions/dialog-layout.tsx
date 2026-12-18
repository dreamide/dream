import { Check } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { ActionError } from "../action-error";

export type NextStepOption<Value extends string> = {
  disabled?: boolean;
  icon: ReactNode;
  label: string;
  value: Value;
};

export const NextStepSelector = <Value extends string>({
  idPrefix,
  onValueChange,
  options,
  value,
}: {
  idPrefix: string;
  onValueChange: (value: Value) => void;
  options: NextStepOption<Value>[];
  value: Value;
}) => (
  <RadioGroup
    className="gap-0 overflow-hidden rounded-lg border border-surface-200 dark:border-surface-800 bg-surface-50 dark:bg-surface-900"
    onValueChange={(nextValue) => onValueChange(nextValue as Value)}
    value={value}
  >
    {options.map((option, index) => {
      const checked = option.value === value;
      const optionId = `${idPrefix}-${option.value}`;
      return (
        // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard selection is handled by the radio item inside the row
        <label
          className={cn(
            "flex h-12 items-center gap-2 px-3 text-sm transition-colors",
            index > 0
              ? "border-t border-surface-200 dark:border-surface-800"
              : "",
            option.disabled
              ? "cursor-not-allowed text-surface-400 dark:text-surface-600"
              : "cursor-pointer text-foreground hover:bg-surface-100 dark:hover:bg-surface-800",
          )}
          htmlFor={optionId}
          key={option.value}
          // Select from the row itself rather than relying on the label
          // forwarding the click to the visually hidden radio input.
          onClick={(event) => {
            event.preventDefault();
            if (!option.disabled && !checked) {
              onValueChange(option.value);
            }
          }}
        >
          <RadioGroupItem
            className="sr-only"
            disabled={option.disabled}
            id={optionId}
            value={option.value}
          />
          <span
            className={cn(
              "flex size-4 shrink-0 items-center justify-center [&_svg]:size-4",
              option.disabled
                ? "text-surface-400 dark:text-surface-600"
                : "text-muted-foreground",
            )}
          >
            {option.icon}
          </span>
          <span className="min-w-0 flex-1 truncate">{option.label}</span>
          <Check
            className={cn(
              "size-4 shrink-0 transition-opacity",
              checked ? "opacity-100" : "opacity-0",
            )}
          />
        </label>
      );
    })}
  </RadioGroup>
);

const DialogIcon = ({ children }: { children: ReactNode }) => (
  <div className="flex size-5 shrink-0 items-center justify-center text-muted-foreground [&_svg]:size-5">
    {children}
  </div>
);

export const GitDialogHeader = ({
  icon,
  subtitle,
  title,
}: {
  icon: ReactNode;
  subtitle?: ReactNode;
  title: string;
}) => (
  <DialogHeader className="gap-1 text-left">
    <div className="flex min-w-0 items-center gap-3">
      <DialogIcon>{icon}</DialogIcon>
      <div className="min-w-0">
        <DialogTitle className="text-base leading-6">{title}</DialogTitle>
        {subtitle ? (
          <div className="truncate text-muted-foreground text-sm">
            {subtitle}
          </div>
        ) : null}
      </div>
    </div>
  </DialogHeader>
);

export const DialogMetricRow = ({
  icon,
  label,
  value,
}: {
  icon: ReactNode;
  label: string;
  value: ReactNode;
}) => (
  <div className="flex min-h-8 items-center justify-between gap-4 text-sm">
    <div className="inline-flex items-center gap-2 font-medium text-muted-foreground">
      <span className="flex size-4 shrink-0 items-center justify-center">
        {icon}
      </span>
      <span>{label}</span>
    </div>
    <div className="min-w-0 text-right font-mono text-foreground text-xs">
      {value}
    </div>
  </div>
);

export const removalName = (chunks: ReactNode) => (
  <span className="break-all font-medium text-foreground">{chunks}</span>
);

export function GitRemovalDialog({
  children,
  title,
  description,
  working,
  worktreeRemoved,
  canRemove,
  onClose,
  onRemove,
  removeLabel,
  error,
}: {
  children: ReactNode;
  title: string;
  description: ReactNode;
  working: boolean;
  worktreeRemoved: boolean;
  canRemove: boolean;
  onClose: () => void;
  onRemove: () => void;
  removeLabel: string;
  error: string | null;
}) {
  const commonT = useTranslations("common");
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !working) onClose();
      }}
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {!worktreeRemoved && children}
        <ActionError error={error} announce />
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={working}
            onClick={onClose}
          >
            {worktreeRemoved ? commonT("close") : commonT("cancel")}
          </Button>
          {!worktreeRemoved && (
            <Button
              disabled={working || !canRemove}
              onClick={onRemove}
              type="button"
              variant="destructive"
            >
              {working && <Spinner className="size-4" />}
              {removeLabel}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
