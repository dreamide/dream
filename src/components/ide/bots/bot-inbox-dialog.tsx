// One Bot's inbox: what it told its user, newest first. Opening it marks
// what it shows read, on the Host, so every client's count goes down; what
// was unread when it opened stays marked as new while it is open. Mounted
// once in the shell; opened through bot-inbox.ts.
import { Bell, CircleAlert, MessageSquare, ShieldQuestion } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Spinner } from "@/components/ui/spinner";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import type { BotNotification } from "@/types/ide";
import { useBots } from "./bot-catalog";
import {
  botInboxKey,
  describeBotNotification,
  markBotNotificationsRead,
  showBotChat,
  useBotInbox,
} from "./bot-inbox";

const KIND_ICON = {
  approval: ShieldQuestion,
  failed: CircleAlert,
  message: MessageSquare,
} as const;

/** The words of a run's notification, in the user's language. */
export const useBotNotificationWords = () => {
  const t = useTranslations("bots");
  return useMemo(
    () => ({
      approval: (values: { title: string }) =>
        values.title
          ? t("notificationApproval", values)
          : t("notificationApprovalUntitled"),
      failed: (values: { title: string }) =>
        values.title
          ? t("notificationFailed", values)
          : t("notificationFailedUntitled"),
    }),
    [t],
  );
};

export const BotInboxDialog = () => {
  const t = useTranslations("bots");
  const target = useBotInbox((state) => state.target);
  const setTarget = useBotInbox((state) => state.setTarget);
  const bot = useBots().find(
    (item) => item.hostId === target?.hostId && item.id === target?.botId,
  );
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) setTarget(null);
      }}
      open={target !== null}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl sm:p-8">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Bell className="size-4" />
            {t("inboxFor", { name: bot?.name ?? t("bots") })}
          </DialogTitle>
          <DialogDescription>{t("inboxDescription")}</DialogDescription>
        </DialogHeader>
        {target && bot ? (
          <InboxList
            botId={target.botId}
            hostId={target.hostId}
            key={botInboxKey(target.hostId, target.botId)}
            onShown={() => setTarget(null)}
            projectId={bot.projectId}
          />
        ) : target ? (
          <p className="text-muted-foreground text-sm">{t("botGone")}</p>
        ) : null}
      </DialogContent>
    </Dialog>
  );
};

const InboxList = ({
  botId,
  hostId,
  onShown,
  projectId,
}: {
  botId: string;
  hostId: string;
  onShown: () => void;
  projectId: string;
}) => {
  const t = useTranslations("bots");
  const locale = useLocale();
  const words = useBotNotificationWords();
  const version = useBotInbox(
    (state) => state.versions[botInboxKey(hostId, botId)] ?? 0,
  );
  const [notifications, setNotifications] = useState<BotNotification[] | null>(
    null,
  );
  const [loadError, setLoadError] = useState<string | null>(null);
  // What was unread while this was open: still shown as new once read.
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const latest = useRef(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` asks for a fresh list.
  useEffect(() => {
    const mine = ++latest.current;
    apiClient
      .listBotNotifications({ botId }, { hostId })
      .then(({ notifications: list }) => {
        if (mine !== latest.current) return;
        setNotifications(list);
        setLoadError(null);
        const unread = list.filter((item) => item.readAt === null);
        if (unread.length === 0) return;
        setFresh((current) => {
          const next = new Set(current);
          for (const item of unread) next.add(item.id);
          return next;
        });
        // Seen: read for every client of the Host.
        void markBotNotificationsRead(
          hostId,
          botId,
          unread.map((item) => item.id),
        ).catch((error: unknown) => {
          console.warn("[bots] Unable to mark notifications read.", error);
        });
      })
      .catch((error) => {
        if (mine === latest.current)
          setLoadError(getApiErrorMessage(error, ""));
      });
    return () => {
      latest.current += 1;
    };
  }, [botId, hostId, version]);

  const time = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      month: "short",
      weekday: "short",
    }).format(new Date(iso));

  const open = async (chatId: string) => {
    const shown = await showBotChat(projectId, chatId);
    if (shown === "shown") onShown();
    else toast.error(shown === "unable" ? t("unableToShow") : t("chatGone"));
  };

  if (loadError) {
    return (
      <p className="text-destructive text-sm" role="alert">
        {t("unableToLoadInbox")} {loadError}
      </p>
    );
  }
  if (notifications === null) {
    return (
      <div className="flex items-center gap-2 text-muted-foreground text-sm">
        <Spinner className="size-4" />
        {t("loading")}
      </div>
    );
  }
  if (notifications.length === 0) {
    return <p className="text-muted-foreground text-sm">{t("inboxEmpty")}</p>;
  }
  return (
    <ul className="space-y-2">
      {notifications.map((notification) => {
        const Icon = KIND_ICON[notification.kind] ?? MessageSquare;
        const { detail, headline } = describeBotNotification(
          notification,
          words,
        );
        const isNew = fresh.has(notification.id);
        return (
          <li
            className={cn(
              "flex gap-3 rounded-md border p-3",
              isNew ? "border-primary/40 bg-primary/5" : "border-border",
            )}
            key={notification.id}
          >
            <Icon
              aria-hidden
              className={cn(
                "mt-0.5 size-4 shrink-0",
                notification.kind === "message"
                  ? "text-muted-foreground"
                  : "text-amber-600 dark:text-amber-400",
              )}
            />
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium text-sm">{headline}</span>
                {isNew ? <Badge variant="default">{t("new")}</Badge> : null}
                {notification.urgency === "high" ? (
                  <Badge variant="destructive">{t("urgent")}</Badge>
                ) : null}
              </div>
              {detail ? (
                <p className="whitespace-pre-wrap break-words text-muted-foreground text-sm">
                  {detail}
                </p>
              ) : null}
              <div className="flex items-center gap-2 text-muted-foreground text-xs">
                <time dateTime={notification.createdAt}>
                  {time(notification.createdAt)}
                </time>
                {notification.chatId ? (
                  <Button
                    className="h-auto px-1 py-0 text-xs"
                    onClick={() => {
                      if (notification.chatId) void open(notification.chatId);
                    }}
                    size="sm"
                    type="button"
                    variant="link"
                  >
                    {t("openChat")}
                  </Button>
                ) : null}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
};
