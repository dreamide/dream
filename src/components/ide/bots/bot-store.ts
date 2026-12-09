/**
 * Unified Bot state in this window (GLOSSARY.md, Bot):
 *   - Bot records per Host (stale-listing safe: a listing never restores a Bot
 *     an event removed, never overwrites a newer copy, and keeps one added
 *     since the last listing).
 *   - Bot inbox state (unread counts, run chat ids, per-bot and per-host
 *     invalidation versions/resets).
 *   - Bot schedule/run invalidation versions/resets.
 *   - The create/edit Bot dialog target.
 *
 * One `forgetHost(hostId)` drops all four slices atomically when a Host is
 * forgotten or merged, so no stale unread counts, run-chat ids, invalidation
 * counters, or edit dialogs leak across Host lifecycles.
 */
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore } from "zustand/vanilla";
import type { BotRecord } from "@/types/ide";

export interface HostBot extends BotRecord {
  /** The Host whose catalog holds this Bot. */
  hostId: string;
}

/** What the Bot dialog shows: creating a Bot or editing an existing one. */
export type BotDialogTarget =
  | { kind: "create" }
  | { kind: "edit"; bot: HostBot };

export interface BotStoreState {
  botsByHost: Record<string, HostBot[]>;
  /** Unread notifications, by `host:bot`. */
  unread: Record<string, number>;
  /** The chats that are Bot runs', by host. */
  runChats: Record<string, ReadonlySet<string>>;
  /** Bumped when a Host says a Bot's notifications changed, by `host:bot`. */
  inboxVersions: Record<string, number>;
  /** Bumped when anything of a Host's inbox may have changed, by host. */
  inboxHostVersions: Record<string, number>;
  /** Bumped when a Host's events may have been missed (inbox), by host. */
  inboxResets: Record<string, number>;
  /** Bumped when a Host says a Bot's schedules or runs changed, by `host:bot`. */
  scheduleVersions: Record<string, number>;
  /** Bumped when a Host's events may have been missed (schedules), by host. */
  scheduleResets: Record<string, number>;
  /** Currently open create/edit Bot dialog target, or null. */
  dialogTarget: BotDialogTarget | null;
}

/** What a Host's `bots` events said since its last catalog listing. */
interface HostEvents {
  /** Bots an event removed. Bot ids are never reused. */
  removed: Set<string>;
  /** Bots an event added or changed since the last listing. */
  changed: Set<string>;
}

export const botKey = (hostId: string, botId: string) => `${hostId}:${botId}`;
export const botInboxKey = botKey;

export const botInboxVersionOf = (
  state: Pick<BotStoreState, "inboxResets" | "inboxVersions">,
  hostId: string,
  botId: string,
) =>
  `${state.inboxVersions[botKey(hostId, botId)] ?? 0}:${state.inboxResets[hostId] ?? 0}`;

export const botSchedulesVersionOf = (
  state: Pick<BotStoreState, "scheduleResets" | "scheduleVersions">,
  hostId: string,
  botId: string,
) =>
  `${state.scheduleVersions[botKey(hostId, botId)] ?? 0}:${state.scheduleResets[hostId] ?? 0}`;

const isBotRecord = (value: unknown): value is BotRecord => {
  if (!value || typeof value !== "object") return false;
  const bot = value as Record<string, unknown>;
  return (
    typeof bot.id === "string" &&
    typeof bot.projectId === "string" &&
    typeof bot.name === "string" &&
    typeof bot.provider === "string" &&
    typeof bot.model === "string" &&
    typeof bot.createdAt === "string" &&
    typeof bot.updatedAt === "string"
  );
};

const withHost = (hostId: string, bot: BotRecord): HostBot => ({
  ...bot,
  avatar: bot.avatar && typeof bot.avatar === "object" ? bot.avatar : {},
  hostId,
  mcpServers: Array.isArray(bot.mcpServers) ? bot.mcpServers : [],
});

const byCreation = (a: HostBot, b: HostBot) =>
  a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id);

const bump = (versions: Record<string, number>, key: string) => ({
  ...versions,
  [key]: (versions[key] ?? 0) + 1,
});

const dropPrefix = <T>(record: Record<string, T>, prefix: string) =>
  Object.fromEntries(
    Object.entries(record).filter(([key]) => !key.startsWith(prefix)),
  );

const dropKey = <T>(record: Record<string, T>, key: string) => {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
};

const unreadEqual = (a: Record<string, number>, b: Record<string, number>) => {
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every((key) => a[key] === b[key]);
};

const stringSetEqual = (
  a: ReadonlySet<string> | undefined,
  b: ReadonlySet<string>,
) => Boolean(a && a.size === b.size && [...a].every((value) => b.has(value)));

const initialState = (): BotStoreState => ({
  botsByHost: {},
  dialogTarget: null,
  inboxHostVersions: {},
  inboxResets: {},
  inboxVersions: {},
  runChats: {},
  scheduleResets: {},
  scheduleVersions: {},
  unread: {},
});

export const createBotStore = () => {
  const store = createStore<BotStoreState>(initialState);
  const events = new Map<string, HostEvents>();
  // Incremented by `forgetHost` so in-flight async inbox reads for a forgotten
  // Host can detect the lifecycle boundary and drop stale results.
  const hostGenerations = new Map<string, number>();
  const eventsOf = (hostId: string) => {
    let held = events.get(hostId);
    if (!held) {
      held = { changed: new Set(), removed: new Set() };
      events.set(hostId, held);
    }
    return held;
  };

  const setHostBots = (hostId: string, bots: HostBot[]) => {
    const { botsByHost } = store.getState();
    store.setState({
      botsByHost: { ...botsByHost, [hostId]: [...bots].sort(byCreation) },
    });
  };

  const instance = {
    store,

    /** A Host's catalog listing: its Bots, all of them. */
    replaceHost(hostId: string, bots: unknown) {
      if (!Array.isArray(bots)) return;
      const { changed, removed } = eventsOf(hostId);
      const held = new Map(
        (store.getState().botsByHost[hostId] ?? []).map((bot) => [bot.id, bot]),
      );
      const next = new Map<string, HostBot>();
      for (const bot of bots.filter(isBotRecord)) {
        if (removed.has(bot.id)) continue;
        const mine = held.get(bot.id);
        next.set(
          bot.id,
          mine && mine.updatedAt > bot.updatedAt ? mine : withHost(hostId, bot),
        );
      }
      for (const id of changed) {
        const mine = held.get(id);
        if (mine && !next.has(id)) next.set(id, mine);
      }
      changed.clear();
      setHostBots(hostId, [...next.values()]);
    },

    /** A Host's `bots` event, or this window's own change as answered. */
    apply(
      hostId: string,
      {
        bots = [],
        removedBotIds = [],
      }: { bots?: unknown; removedBotIds?: unknown },
    ) {
      const changed = Array.isArray(bots) ? bots.filter(isBotRecord) : [];
      const removed = new Set(
        Array.isArray(removedBotIds)
          ? removedBotIds.filter((id): id is string => typeof id === "string")
          : [],
      );
      if (changed.length === 0 && removed.size === 0) return;
      const heard = eventsOf(hostId);
      const byId = new Map(
        (store.getState().botsByHost[hostId] ?? []).map((bot) => [bot.id, bot]),
      );
      for (const id of removed) {
        byId.delete(id);
        heard.removed.add(id);
        heard.changed.delete(id);
      }
      for (const bot of changed) {
        if (heard.removed.has(bot.id)) continue;
        const mine = byId.get(bot.id);
        if (mine && mine.updatedAt > bot.updatedAt) continue;
        byId.set(bot.id, withHost(hostId, bot));
        heard.changed.add(bot.id);
      }
      setHostBots(hostId, [...byId.values()]);
    },

    /** Drops every Bot record, inbox count, run chat set, and version for a Host. */
    forgetHost(hostId: string) {
      events.delete(hostId);
      hostGenerations.set(hostId, (hostGenerations.get(hostId) ?? 0) + 1);
      const prefix = `${hostId}:`;
      store.setState((state) => ({
        botsByHost: dropKey(state.botsByHost, hostId),
        dialogTarget:
          state.dialogTarget?.kind === "edit" &&
          state.dialogTarget.bot.hostId === hostId
            ? null
            : state.dialogTarget,
        inboxHostVersions: dropKey(state.inboxHostVersions, hostId),
        inboxResets: dropKey(state.inboxResets, hostId),
        inboxVersions: dropPrefix(state.inboxVersions, prefix),
        runChats: dropKey(state.runChats, hostId),
        scheduleResets: dropKey(state.scheduleResets, hostId),
        scheduleVersions: dropPrefix(state.scheduleVersions, prefix),
        unread: dropPrefix(state.unread, prefix),
      }));
    },

    /** Lifecycle generation for `hostId`, bumped on every `forgetHost`. */
    hostGeneration(hostId: string): number {
      return hostGenerations.get(hostId) ?? 0;
    },

    /** Every Bot this window knows, on every Host, oldest first. */
    all(): HostBot[] {
      return Object.values(store.getState().botsByHost).flat().sort(byCreation);
    },

    /** The Bot whose Project is `projectId`, or null. */
    byProject(projectId: string): HostBot | null {
      for (const hostBots of Object.values(store.getState().botsByHost)) {
        const match = hostBots.find((bot) => bot.projectId === projectId);
        if (match) return match;
      }
      return null;
    },

    /** One Bot on `hostId` by its id, or null. */
    byId(hostId: string, botId: string): HostBot | null {
      return (
        store.getState().botsByHost[hostId]?.find((bot) => bot.id === botId) ??
        null
      );
    },

    /** Marks a Bot's inbox notifications as changed on `hostId`. */
    inboxChanged(hostId: string, botId: string) {
      store.setState((state) => ({
        inboxHostVersions: bump(state.inboxHostVersions, hostId),
        inboxVersions: bump(state.inboxVersions, botKey(hostId, botId)),
      }));
    },

    /** Replaces `hostId`'s unread counts and Bot run chat ids. */
    setInboxSummary(
      hostId: string,
      {
        unread,
        runChatIds = [],
      }: { unread: Record<string, number>; runChatIds?: string[] },
    ) {
      store.setState((state) => {
        const nextUnread = dropPrefix(state.unread, `${hostId}:`);
        for (const [botId, count] of Object.entries(unread)) {
          if (typeof count === "number" && count > 0) {
            nextUnread[botKey(hostId, botId)] = count;
          }
        }
        const nextRunChats = new Set(runChatIds);
        const unreadUnchanged = unreadEqual(state.unread, nextUnread);
        const runChatsUnchanged = stringSetEqual(
          state.runChats[hostId],
          nextRunChats,
        );
        if (unreadUnchanged && runChatsUnchanged) return state;
        return {
          ...(runChatsUnchanged
            ? {}
            : { runChats: { ...state.runChats, [hostId]: nextRunChats } }),
          ...(unreadUnchanged ? {} : { unread: nextUnread }),
        };
      });
    },

    /** Whether a chat is one of a Bot run's, as its Host last said. */
    isBotRunChat(chatId: string): boolean {
      return Object.values(store.getState().runChats).some((chats) =>
        chats.has(chatId),
      );
    },

    /** Marks a Bot's schedules or runs as changed on `hostId`. */
    schedulesChanged(hostId: string, botId: string) {
      store.setState((state) => ({
        scheduleVersions: bump(state.scheduleVersions, botKey(hostId, botId)),
      }));
    },

    /** A Host's events may have been missed: re-read both inbox and schedules. */
    hostReset(hostId: string) {
      store.setState((state) => ({
        inboxHostVersions: bump(state.inboxHostVersions, hostId),
        inboxResets: bump(state.inboxResets, hostId),
        scheduleResets: bump(state.scheduleResets, hostId),
      }));
    },

    /** Sets or clears the create/edit Bot dialog target. */
    setDialogTarget(target: BotDialogTarget | null) {
      store.setState({ dialogTarget: target });
    },
  };
  return instance;
};

export type BotStore = ReturnType<typeof createBotStore>;

/** This window's unified Bot state. */
export const botStore = createBotStore();

/** Every Bot this window knows, oldest first. */
export const useBots = (): HostBot[] =>
  useStore(
    botStore.store,
    useShallow((state) =>
      Object.values(state.botsByHost).flat().sort(byCreation),
    ),
  );

/** The Bot whose Project is `projectId`, or null. */
export const useBotOfProject = (projectId: string | null): HostBot | null =>
  useStore(
    botStore.store,
    (state) =>
      (projectId &&
        Object.values(state.botsByHost)
          .flat()
          .find((bot) => bot.projectId === projectId)) ||
      null,
  );

/** How many notifications a Bot has unread. */
export const useBotUnread = (hostId: string, botId: string): number =>
  useStore(botStore.store, (state) => state.unread[botKey(hostId, botId)] ?? 0);

/** Unread notification counts across all Bots, keyed by `host:bot`. */
export const useBotUnreadMap = (): Record<string, number> =>
  useStore(botStore.store, (state) => state.unread);

/** A Bot's inbox invalidation version, for the Activity view. */
export const useBotInboxVersion = (hostId: string, botId: string): string =>
  useStore(botStore.store, (state) => botInboxVersionOf(state, hostId, botId));

/** A Bot's schedule/run invalidation version, for Schedules & Activity views. */
export const useBotSchedulesVersion = (hostId: string, botId: string): string =>
  useStore(botStore.store, (state) =>
    botSchedulesVersionOf(state, hostId, botId),
  );

/** Whether a chat is one of a Bot run's, as its Host last said. */
export const isBotRunChat = (chatId: string) => botStore.isBotRunChat(chatId);

/** Current Bot create/edit dialog target. */
export const useBotDialogTarget = () =>
  useStore(botStore.store, (state) => state.dialogTarget);

/** Opens the dialog that creates a Bot. */
export const showCreateBotDialog = () => {
  botStore.setDialogTarget({ kind: "create" });
};

/** Opens the dialog that edits an existing Bot's settings. */
export const showEditBotDialog = (bot: HostBot) => {
  botStore.setDialogTarget({ bot, kind: "edit" });
};
