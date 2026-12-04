import { useTranslations } from "next-intl";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";

export interface ChatStatusFlags {
  awaiting: boolean;
  completed: boolean;
  running: boolean;
  titleGenerating: boolean;
}

/**
 * A chat row's state, most urgent first: waiting on its user, running,
 * finished unseen, or naming itself. Nothing when it is idle.
 */
export const ChatStatusIndicator = ({
  awaiting,
  completed,
  running,
  titleGenerating,
}: ChatStatusFlags) => {
  const t = useTranslations("projects");
  const indicator = awaiting ? (
    <StatusDot aria-label={t("chatAwaitingApproval")} color="amber" pulse />
  ) : running ? (
    <Spinner aria-label={t("chatStreaming")} className="size-3 shrink-0" />
  ) : completed ? (
    <StatusDot aria-label={t("chatFinished")} color="green" />
  ) : titleGenerating ? (
    <Spinner className="size-3 shrink-0" />
  ) : null;

  return indicator ? (
    <div className="flex size-4 shrink-0 items-center justify-center">
      {indicator}
    </div>
  ) : null;
};
