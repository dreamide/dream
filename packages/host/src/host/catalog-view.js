// What of the catalog one client is sent. A client names the Project kinds
// it shows (@dream/protocol/project-kinds.js) when it lists the catalog or opens the
// host socket, and is sent only the Projects of those kinds, their chats and
// the events about them. A kind a client has no view for stays out of it,
// so it can neither show nor rewrite it.
//
// Filtering an event needs to know the Project of every id it names, as it
// was when the event happened: a removed Project's kind is gone from the
// database by the time a client resumes. The catalog index keeps, in
// memory, each Project's facts and each chat's Project. It is loaded from
// the database once and kept current by the catalog channel's own events,
// which every change the catalog makes is announced as. Each event is
// stamped with the facts of the ids it names before it is applied, and
// replayed events are filtered with those.
//
// A credential's Grant narrows a view further (grantView): a Grant that
// reaches only some Projects sees only those, by each Project's id and the
// App token that created it, which the index keeps beside its kind.

import {
  BOT_KIND,
  clientKindsOf,
  DEFAULT_CLIENT_KINDS,
  projectKindOf,
} from "@dream/protocol/project-kinds.js";
import { grantReaches, reachesAll } from "./auth/grants.js";

/**
 * @typedef {{ kind: string, id?: string, owner?: string | null }} ProjectFacts
 * @typedef {{
 *   projects: Map<string, ProjectFacts>,
 *   chats: Map<string, string>,
 * }} EventFacts the facts of the Projects and the Projects of the chats an
 *   event names, as they were when it happened
 * @typedef {{
 *   sees: (facts: ProjectFacts | undefined) => boolean,
 * }} CatalogView what one client is sent: `sees` is given a Project's
 *   facts, or undefined for an id the index does not know
 */

const isRecord = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const strings = (value) =>
  Array.isArray(value) ? value.filter((id) => typeof id === "string") : [];

/** The facts a catalog Project (raw, as the catalog shares it) carries. */
export const factsOfProject = (project) => ({
  kind: projectKindOf(isRecord(project) ? project.standalone : null),
});

/** @type {Map<string, CatalogView>} */
const views = new Map();
// Bounds the views kept for sharing; a set of kinds past it gets a view of
// its own each time, which only costs the sharing.
const VIEWS_KEPT = 64;

/**
 * The view of a client that shows `kinds` (the defaults when it names
 * none). An id the index does not know is shown to a client that shows
 * every built-in kind, as every client did before kinds, and hidden from
 * one that names others.
 * @param {unknown} kinds
 * @returns {CatalogView}
 */
export const kindsView = (kinds) => {
  const shown = clientKindsOf(kinds);
  // One view per set of kinds, so clients that show the same kinds share
  // each event's serialized text (host-socket.js).
  const key = [...shown].sort().join(" ");
  const cached = views.get(key);
  if (cached) return cached;
  const unknown = DEFAULT_CLIENT_KINDS.every((kind) => shown.has(kind));
  const view = {
    sees: (facts) => (facts ? shown.has(facts.kind) : unknown),
  };
  if (views.size < VIEWS_KEPT) views.set(key, view);
  return view;
};

/** What a client that names no kinds is sent. */
export const DEFAULT_CATALOG_VIEW = kindsView(undefined);

/**
 * `view` narrowed to what `grant` reaches (host/auth/grants.js). A Grant
 * that reaches every Project leaves it as it is, so its clients still share
 * each event's text.
 * @param {CatalogView} view
 * @param {{ reach: any, tokenId: string | null }} grant
 * @returns {CatalogView}
 */
export const grantView = (view, grant) =>
  reachesAll(grant)
    ? view
    : { sees: (facts) => view.sees(facts) && grantReaches(grant, facts) };

/**
 * The catalog index: each Project's facts and each chat's Project. A
 * removed Project or chat keeps its entry: an event about it can still
 * follow (a turn ending, an approval settling), and it must go to the same
 * clients its earlier events went to. Entries are ids and a kind each.
 */
export function createCatalogIndex() {
  /** @type {Map<string, ProjectFacts>} */
  const projects = new Map();
  /** @type {Map<string, string>} */
  const chats = new Map();
  /** The App token that created each Project it names. */
  /** @type {Map<string, string>} */
  const owners = new Map();
  /** A Project's facts with its id and creator. */
  const known = (id, facts) =>
    facts ? { ...facts, id, owner: owners.get(id) ?? null } : undefined;
  // The ids events wrote before the snapshot was loaded: what they said is
  // newer than it. A removal needs no such care, since entries are kept;
  // the snapshot fills in a Project removed before it loaded. Null once it
  // is loaded.
  /** @type {{ projects: Set<string>, chats: Set<string> } | null} */
  let written = { chats: new Set(), projects: new Set() };

  return {
    /**
     * Fills the index from the database (the `catalog-index` read). What an
     * event has already written is kept.
     * @param {{ projects?: { id: string, kind: string, owner?: string | null }[], chats?: { id: string, projectId: string }[] }} snapshot
     */
    load(snapshot) {
      for (const project of snapshot.projects ?? []) {
        if (project.owner && !owners.has(project.id))
          owners.set(project.id, project.owner);
        if (!written?.projects.has(project.id))
          projects.set(project.id, { kind: project.kind });
      }
      for (const chat of snapshot.chats ?? []) {
        if (!written?.chats.has(chat.id)) chats.set(chat.id, chat.projectId);
      }
      written = null;
    },

    /**
     * The facts of every id `event` names, as they are now: read before
     * the event is applied (observe), so a removed Project still has its
     * kind.
     * @param {Record<string, unknown>} event
     * @returns {EventFacts}
     */
    factsOf(event) {
      /** @type {EventFacts} */
      const facts = { chats: new Map(), projects: new Map() };
      const addProject = (id) => {
        if (facts.projects.has(id)) return;
        const found = known(id, projects.get(id));
        if (found) facts.projects.set(id, found);
      };
      const addChat = (id) => {
        if (facts.chats.has(id)) return;
        const projectId = chats.get(id);
        if (projectId === undefined) return;
        facts.chats.set(id, projectId);
        addProject(projectId);
      };
      if (event.kind === "changes") {
        for (const project of Array.isArray(event.projects)
          ? event.projects
          : []) {
          if (isRecord(project) && typeof project.id === "string")
            facts.projects.set(
              project.id,
              known(project.id, factsOfProject(project)),
            );
        }
        for (const chat of Array.isArray(event.chats) ? event.chats : []) {
          if (
            isRecord(chat) &&
            typeof chat.id === "string" &&
            typeof chat.projectId === "string"
          ) {
            facts.chats.set(chat.id, chat.projectId);
            addProject(chat.projectId);
          }
        }
        for (const id of strings(event.removedProjectIds)) addProject(id);
        for (const id of strings(event.removedChatIds)) addChat(id);
        return facts;
      }
      if (typeof event.chatId === "string") addChat(event.chatId);
      for (const id of strings(event.chatIds)) addChat(id);
      return facts;
    },

    /**
     * Records that the App token `tokenId` created Project `projectId`,
     * before the event announcing it is stamped.
     * @param {string} projectId
     * @param {string} tokenId
     */
    own(projectId, tokenId) {
      owners.set(projectId, tokenId);
    },

    /**
     * The facts of one Project as the index knows them, or undefined.
     * @param {string} projectId
     * @returns {ProjectFacts | undefined}
     */
    project(projectId) {
      return known(projectId, projects.get(projectId));
    },

    /**
     * The Project of one chat as the index knows it, or undefined.
     * @param {string} chatId
     */
    projectOfChat(chatId) {
      return chats.get(chatId);
    },

    /**
     * Applies an event to the index. A removal changes nothing: entries
     * are kept (see above).
     * @param {Record<string, unknown>} event
     */
    observe(event) {
      if (event.kind !== "changes") return;
      for (const project of Array.isArray(event.projects)
        ? event.projects
        : []) {
        if (!isRecord(project) || typeof project.id !== "string") continue;
        projects.set(project.id, factsOfProject(project));
        written?.projects.add(project.id);
      }
      for (const chat of Array.isArray(event.chats) ? event.chats : []) {
        if (
          !isRecord(chat) ||
          typeof chat.id !== "string" ||
          typeof chat.projectId !== "string"
        )
          continue;
        chats.set(chat.id, chat.projectId);
        written?.chats.add(chat.id);
      }
    },
  };
}

/**
 * `event` as a client with `view` is sent it, or null when it is about
 * nothing that client sees. A change set keeps only what the client sees;
 * an event about a chat goes only to clients that see the chat; an event
 * about Bots only to clients that show Bots.
 * @param {Record<string, unknown>} event
 * @param {EventFacts} facts the facts stamped on it when it happened
 * @param {CatalogView} view
 * @returns {Record<string, unknown> | null}
 */
export function filterCatalogEvent(event, facts, view) {
  const seesProject = (id) => view.sees(facts.projects.get(id));
  const seesChat = (id) => {
    const projectId = facts.chats.get(id);
    return projectId === undefined
      ? view.sees(undefined)
      : seesProject(projectId);
  };

  if (event.kind === "changes") {
    const allProjects = Array.isArray(event.projects) ? event.projects : [];
    const allChats = Array.isArray(event.chats) ? event.chats : [];
    const allRemovedProjectIds = strings(event.removedProjectIds);
    const allRemovedChatIds = strings(event.removedChatIds);
    const projects = allProjects.filter(
      (project) => isRecord(project) && seesProject(project.id),
    );
    const chats = allChats.filter(
      (chat) => isRecord(chat) && seesChat(chat.id),
    );
    const removedProjectIds = allRemovedProjectIds.filter(seesProject);
    const removedChatIds = allRemovedChatIds.filter(seesChat);
    const count = (...lists) =>
      lists.reduce((total, list) => total + list.length, 0);
    // A change set about only what this client does not see is not sent.
    if (
      count(projects, chats, removedProjectIds, removedChatIds) === 0 &&
      count(allProjects, allChats, allRemovedProjectIds, allRemovedChatIds) > 0
    ) {
      return null;
    }
    return { ...event, chats, projects, removedChatIds, removedProjectIds };
  }

  if (
    event.kind === "bots" ||
    event.kind === "botNotifications" ||
    event.kind === "botSchedules"
  ) {
    return view.sees({ kind: BOT_KIND }) ? event : null;
  }

  // An event about several chats (a queue change names the chat and its
  // parent) keeps the ones the client sees, and names one of those.
  if (Array.isArray(event.chatIds)) {
    const chatIds = strings(event.chatIds).filter(seesChat);
    const chatId =
      typeof event.chatId === "string" && seesChat(event.chatId)
        ? event.chatId
        : chatIds[0];
    if (chatId === undefined) return null;
    return {
      ...event,
      chatIds,
      ...(typeof event.chatId === "string" ? { chatId } : {}),
    };
  }
  if (typeof event.chatId === "string" && !seesChat(event.chatId)) return null;
  return event;
}

/**
 * The catalog listing (catalog.list) as a client with `view` is sent it:
 * the Projects it sees, their chats, the Bots of those Projects, and the
 * chats with a turn running or waiting on an approval among them.
 * @param {{ projects: any[], chats: any[], bots?: any[], runningChatIds?: string[], awaitingApprovalChatIds?: string[] }} listing
 * @param {CatalogView} view
 * @param {{ ownerOf?: (projectId: string) => string | null }} [options]
 *   `ownerOf`: the App token that created a Project, for a Grant's view.
 */
export function filterCatalogListing(listing, view, { ownerOf } = {}) {
  const projects = listing.projects.filter((project) =>
    view.sees({
      ...factsOfProject(project),
      id: project.id,
      owner: ownerOf?.(project.id) ?? null,
    }),
  );
  const projectIds = new Set(projects.map((project) => project.id));
  const chats = listing.chats.filter((chat) => projectIds.has(chat.projectId));
  const chatIds = new Set(chats.map((chat) => chat.id));
  const ofChats = (ids) =>
    Array.isArray(ids) ? ids.filter((id) => chatIds.has(id)) : ids;
  return {
    ...listing,
    ...(Array.isArray(listing.bots)
      ? {
          bots: listing.bots.filter((bot) => projectIds.has(bot?.projectId)),
        }
      : {}),
    awaitingApprovalChatIds: ofChats(listing.awaitingApprovalChatIds),
    chats,
    projects,
    runningChatIds: ofChats(listing.runningChatIds),
  };
}
