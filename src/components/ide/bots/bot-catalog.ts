/**
 * The Bots this window knows, per Host (GLOSSARY.md, Bot): each Host's
 * catalog listing replaces its Bots, its `bots` events change them, and this
 * window's own changes apply the Host's answer (the Host does not echo a
 * window's own events back to it). A forgotten Host's Bots leave with it.
 *
 * A listing can be older than an event that arrived while it was in flight,
 * so a listing never brings back a Bot an event removed, never replaces a
 * newer copy of one, and keeps one an event added since the last listing.
 */
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { createStore } from "zustand/vanilla";
import type { BotRecord } from "@/types/ide";

export interface HostBot extends BotRecord {
  /** The Host whose catalog holds this Bot. */
  hostId: string;
}

interface BotCatalogState {
  botsByHost: Record<string, HostBot[]>;
}

/** What a Host's events said since its last listing. */
interface HostEvents {
  /** Bots an event removed. Bot ids are never reused. */
  removed: Set<string>;
  /** Bots an event added or changed since the last listing. */
  changed: Set<string>;
}

const isBotRecord = (value: unknown): value is BotRecord => {
  if (!value || typeof value !== "object") return false;
  const bot = value as Record<string, unknown>;
  return (
    typeof bot.id === "string" &&
    typeof bot.projectId === "string" &&
    typeof bot.homeChatId === "string" &&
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

export const createBotCatalog = () => {
  const store = createStore<BotCatalogState>(() => ({ botsByHost: {} }));
  const events = new Map<string, HostEvents>();
  const eventsOf = (hostId: string) => {
    let held = events.get(hostId);
    if (!held) {
      held = { changed: new Set(), removed: new Set() };
      events.set(hostId, held);
    }
    return held;
  };

  const setHost = (hostId: string, bots: HostBot[]) => {
    const { botsByHost } = store.getState();
    store.setState({
      botsByHost: { ...botsByHost, [hostId]: [...bots].sort(byCreation) },
    });
  };

  const catalog = {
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
      setHost(hostId, [...next.values()]);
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
      setHost(hostId, [...byId.values()]);
    },

    /** Drops a Host this window no longer knows. */
    forgetHost(hostId: string) {
      events.delete(hostId);
      const { botsByHost } = store.getState();
      if (!(hostId in botsByHost)) return;
      const next = { ...botsByHost };
      delete next[hostId];
      store.setState({ botsByHost: next });
    },

    /** Every Bot this window knows, on every Host, oldest first. */
    all(): HostBot[] {
      return Object.values(store.getState().botsByHost).flat().sort(byCreation);
    },

    /** The Bot whose Project is `projectId`, or null. */
    byProject(projectId: string): HostBot | null {
      return catalog.all().find((bot) => bot.projectId === projectId) ?? null;
    },

    /** Whether `chatId` is a Bot's home chat, which lasts as long as it. */
    isHomeChat(chatId: string): boolean {
      return Object.values(store.getState().botsByHost).some((bots) =>
        bots.some((bot) => bot.homeChatId === chatId),
      );
    },
  };
  return catalog;
};

/** This window's Bots. */
export const botCatalog = createBotCatalog();

/** Every Bot this window knows, oldest first. */
export const useBots = (): HostBot[] =>
  useStore(
    botCatalog.store,
    useShallow((state) =>
      Object.values(state.botsByHost).flat().sort(byCreation),
    ),
  );

/** The Bot whose Project is `projectId`, or null. */
export const useBotOfProject = (projectId: string | null): HostBot | null =>
  useStore(
    botCatalog.store,
    (state) =>
      (projectId &&
        Object.values(state.botsByHost)
          .flat()
          .find((bot) => bot.projectId === projectId)) ||
      null,
  );
