import type { IdeState } from "./ide-store-types";

type Activity = Pick<
  IdeState,
  "hostRunningChatIds" | "hostAwaitingApprovalChatIds"
>;
type Owners = Record<string, true>;
type Snapshot = {
  runningChatIds?: string[];
  awaitingApprovalChatIds?: string[];
};

export const setHostFlag = (
  flags: Owners,

  chatId: string,
  active: boolean,
): Owners => {
  const owner = flags[chatId];
  if (active) return owner ? flags : { ...flags, [chatId]: true };
  if (!owner) return flags;
  const next = { ...flags };
  delete next[chatId];
  return next;
};

const replaceFlags = (ids: string[]): Owners =>
  Object.fromEntries(ids.map((id) => [id, true]));
export const replaceHostActivity = (
  _state: Activity,

  snapshot: Snapshot,
): Activity => ({
  hostRunningChatIds: replaceFlags(snapshot.runningChatIds ?? []),
  hostAwaitingApprovalChatIds: replaceFlags(
    snapshot.awaitingApprovalChatIds ?? [],
  ),
});
