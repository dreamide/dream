import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DialogFooter } from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";

export function PendingSubmitFooter({
  pending,
  canSubmit,
  onCancel,
  label,
}: {
  pending: boolean;
  canSubmit: boolean;
  onCancel: () => void;
  label: string;
}) {
  const commonT = useTranslations("common");
  return (
    <DialogFooter>
      <Button
        disabled={pending}
        onClick={onCancel}
        type="button"
        variant="ghost"
      >
        {commonT("cancel")}
      </Button>
      <Button
        disabled={pending || !canSubmit}
        type="submit"
        aria-busy={pending}
      >
        {pending && <Spinner aria-hidden="true" className="size-3.5" />}
        {label}
      </Button>
    </DialogFooter>
  );
}
