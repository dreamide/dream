import { Clock } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { hostKeepsSchedules, openScheduleForm } from "./schedules-store";

/** Beside a bot's send button: schedules the prompt instead of sending it. */
export function ScheduleButton({
  chatId,
  hasAttachments,
}: {
  chatId: string;
  hasAttachments: boolean;
}) {
  const t = useTranslations("schedules");
  if (!hostKeepsSchedules()) return null;
  const label = t(hasAttachments ? "attachments" : "schedule");
  return (
    // A disabled button shows no title of its own.
    <span title={label}>
      <Button
        aria-label={label}
        className="text-muted-foreground"
        disabled={hasAttachments}
        onClick={() => openScheduleForm(chatId)}
        size="icon-sm"
        type="button"
        variant="ghost"
      >
        <Clock />
      </Button>
    </span>
  );
}
