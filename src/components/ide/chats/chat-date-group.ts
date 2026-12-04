import type { ChatConfig } from "@/types/ide";

/**
 * The heading a chat sits under in the Chats sidebar: pinned chats first,
 * then by the local calendar day it was last active on.
 */
export type ChatDateGroup =
  | "pinned"
  | "today"
  | "yesterday"
  | "previous7Days"
  | "previous30Days"
  | "older";

const startOfLocalDay = (instant: number) => {
  const day = new Date(instant);
  day.setHours(0, 0, 0, 0);
  return day;
};

/** Whole local calendar days from `instant` to `now` (0 for the same day). */
const localDaysBefore = (instant: number, now: number) => {
  const from = startOfLocalDay(instant);
  const to = startOfLocalDay(now);
  // Counted on the calendar rather than in milliseconds, so a day that
  // gains or loses an hour to daylight saving is still one day.
  return Math.round(
    (Date.UTC(to.getFullYear(), to.getMonth(), to.getDate()) -
      Date.UTC(from.getFullYear(), from.getMonth(), from.getDate())) /
      86_400_000,
  );
};

export const chatDateGroup = (
  chat: Pick<ChatConfig, "createdAt" | "pinned" | "updatedAt">,
  now = Date.now(),
): ChatDateGroup => {
  if (chat.pinned) return "pinned";
  const lastActive = Date.parse(chat.updatedAt || chat.createdAt);
  if (Number.isNaN(lastActive)) return "older";
  // A clock that moved back leaves a chat "in the future": it is today's.
  const days = Math.max(0, localDaysBefore(lastActive, now));
  if (days === 0) return "today";
  if (days === 1) return "yesterday";
  if (days < 7) return "previous7Days";
  if (days < 30) return "previous30Days";
  return "older";
};
