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
import { Spinner } from "@/components/ui/spinner";
import { ActionError } from "../action-error";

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
