// Asks before deleting a Bot, from its row's menu in the Bots sidebar or
// its profile's Settings tab. Deleting takes its chats and memory with it.
import { useTranslations } from "next-intl";
import { useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Spinner } from "@/components/ui/spinner";
import { getApiErrorMessage } from "@/lib/api-client";
import { botActions } from "./bot-actions";
import type { HostBot } from "./bot-catalog";

export const BotDeleteDialog = ({
  bot,
  onClose,
}: {
  /** The Bot to delete; none closes the dialog. */
  bot: HostBot | null;
  onClose: () => void;
}) => {
  const t = useTranslations("bots");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Kept while the dialog closes, so its words do not vanish first.
  const [shown, setShown] = useState<HostBot | null>(bot);
  if (bot && bot !== shown) setShown(bot);

  const remove = async () => {
    if (!bot) return;
    setBusy(true);
    setError(null);
    try {
      await botActions.remove(bot.hostId, bot);
      onClose();
    } catch (caught) {
      setError(getApiErrorMessage(caught, t("unableToDelete")));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (open || busy) return;
        setError(null);
        onClose();
      }}
      open={bot !== null}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t("deleteTitle", { name: shown?.name ?? "" })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t("deleteDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{t("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            // Stays open until the Bot is gone, or says why it is not.
            onClick={() => void remove()}
            variant="destructive"
          >
            {busy ? <Spinner className="size-4" /> : null}
            {t("delete")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
};
