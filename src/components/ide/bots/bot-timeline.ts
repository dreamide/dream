import type { ChatConfig } from "@/types/ide";

/** When a chat's result came: a scheduled one's start, else its last turn. */
export const resultTime = (chat: ChatConfig) =>
  chat.schedule?.startedAt ?? (chat.updatedAt || chat.createdAt);

const newestFirst = (left: ChatConfig, right: ChatConfig) =>
  Number(right.pinned) - Number(left.pinned) ||
  Date.parse(resultTime(right)) - Date.parse(resultTime(left));

/**
 * The bots' chats as their timeline lists them, pinned first and then newest
 * first: `limit` chats with their subagents' chats, and whether there are
 * more. Unused drafts are left out.
 */
export const botTimeline = (
  chats: ChatConfig[],
  botIds: ReadonlySet<string>,
  limit = Number.POSITIVE_INFINITY,
) => {
  const own = new Map(
    chats
      .filter((chat) => chat.deletedAt === null && botIds.has(chat.projectId))
      .map((chat) => [chat.id, chat]),
  );
  const rootOf = (chat: ChatConfig) => {
    let root = chat;
    const passed = new Set<string>();
    while (root.delegatedByChatId && !passed.has(root.id)) {
      passed.add(root.id);
      const parent = own.get(root.delegatedByChatId);
      if (!parent) break;
      root = parent;
    }
    return root;
  };
  const listed = [...own.values()].sort(newestFirst);
  const roots = listed.filter(
    (chat) =>
      rootOf(chat) === chat &&
      (chat.messageCount > 0 ||
        chat.pinned ||
        chat.schedule ||
        chat.delegatedByChatId),
  );
  const kept = new Set(roots.slice(0, limit).map((chat) => chat.id));
  return {
    chats: listed.filter((chat) => kept.has(rootOf(chat).id)),
    more: roots.length > limit,
  };
};

const startOfDay = (date: Date) =>
  new Date(date.getFullYear(), date.getMonth(), date.getDate());

/** A day's heading: “Today”, “Yesterday”, then its date. */
export const dayLabel = (iso: string, locale: string, now = new Date()) => {
  const at = new Date(iso);
  const days = Math.round(
    (startOfDay(at).getTime() - startOfDay(now).getTime()) / 86_400_000,
  );
  if (days === 0 || days === -1) {
    const label = new Intl.RelativeTimeFormat(locale, {
      numeric: "auto",
    }).format(days, "day");
    return label.charAt(0).toLocaleUpperCase(locale) + label.slice(1);
  }
  return new Intl.DateTimeFormat(locale, {
    day: "numeric",
    month: "long",
    weekday: "long",
    ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
  }).format(at);
};
