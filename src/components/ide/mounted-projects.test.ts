import assert from "node:assert/strict";
import { test } from "vitest";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import {
  resolveMountedProjects,
  STANDALONE_CHAT_KEEP_ALIVE_LIMIT,
  updateRecentStandaloneChatIds,
} from "./mounted-projects";

const makeStandalone = (id: string): ProjectConfig => ({
  ...createProjectConfig(`/chats/${id}`, DEFAULT_SETTINGS),
  id,
  standalone: { createdAt: "2026-01-01T00:00:00.000Z", kind: "chat" },
});

const makeOrdinary = (id: string): ProjectConfig => ({
  ...createProjectConfig(`/work/${id}`, DEFAULT_SETTINGS),
  id,
});

test("keeps recently visited closed standalone chat projects mounted up to the keep-alive limit", () => {
  const closed = Array.from(
    { length: STANDALONE_CHAT_KEEP_ALIVE_LIMIT + 2 },
    (_, i) => makeStandalone(`s${i}`),
  );
  const liveIds = new Set(closed.map((p) => p.id));

  let recent: string[] = [];
  for (const project of closed) {
    recent = updateRecentStandaloneChatIds(recent, {
      activeProjectId: project.id,
      closedProjects: closed.filter((p) => p.id !== project.id),
      liveChatProjectIds: liveIds,
      projects: [project],
    });
  }

  assert.equal(recent.length, STANDALONE_CHAT_KEEP_ALIVE_LIMIT);
  assert.equal(recent[0], closed[closed.length - 1]?.id);
  // Oldest standalone chats beyond the limit are evicted.
  assert.equal(recent.includes("s0"), false);
  assert.equal(recent.includes("s1"), false);
});

test("preserves deferredActiveProjectId while outgoing standalone chat moves to closedProjects", () => {
  const outgoing = makeStandalone("chat-a");
  const incoming = makeStandalone("chat-b");
  const recent = ["chat-a"];

  // Urgent render before the deferred transition catches up: outgoing stays
  // rendered on top and incoming does not mount synchronously on frame 1.
  const urgent = resolveMountedProjects({
    activeProjectId: incoming.id,
    agentBrowserProjectIds: [],
    closedProjects: [outgoing],
    deferredActiveProjectId: outgoing.id,
    projects: [incoming],
    recentStandaloneChatIds: recent,
    visitedProjectIds: [outgoing.id],
  });

  assert.equal(urgent.renderedActiveProjectId, outgoing.id);
  assert.deepEqual(
    urgent.mountedProjects.map((p) => p.id),
    [outgoing.id],
  );

  // Deferred render once React finishes transitioning to incoming: incoming
  // mounts on top while outgoing remains mounted at z-0 for instant return.
  const settled = resolveMountedProjects({
    activeProjectId: incoming.id,
    agentBrowserProjectIds: [],
    closedProjects: [outgoing],
    deferredActiveProjectId: incoming.id,
    projects: [incoming],
    recentStandaloneChatIds: [incoming.id, outgoing.id],
    visitedProjectIds: [outgoing.id],
  });

  assert.equal(settled.renderedActiveProjectId, incoming.id);
  assert.deepEqual(
    settled.mountedProjects.map((p) => p.id),
    [outgoing.id, incoming.id],
  );
});

test("keeps a warm standalone chat mounted without reordering when returning to it", () => {
  const chatA = makeStandalone("chat-a");
  const chatB = makeStandalone("chat-b");

  // While on chat-b, chat-a is in closedProjects but still kept alive.
  const onB = resolveMountedProjects({
    activeProjectId: chatB.id,
    agentBrowserProjectIds: [],
    closedProjects: [chatA],
    deferredActiveProjectId: chatB.id,
    projects: [chatB],
    recentStandaloneChatIds: [chatB.id, chatA.id],
    visitedProjectIds: [chatB.id],
  });
  assert.deepEqual(
    onB.mountedProjects.map((p) => p.id),
    [chatA.id, chatB.id],
  );

  // Returning to chat-a moves chat-a back into `projects` while deferredActiveProjectId
  // is still chat-b: because chat-a is already mounted, it flips on top immediately
  // without unmounting or changing DOM order!
  const returningUrgent = resolveMountedProjects({
    activeProjectId: chatA.id,
    agentBrowserProjectIds: [],
    closedProjects: [chatB],
    deferredActiveProjectId: chatB.id,
    projects: [chatA],
    recentStandaloneChatIds: [chatB.id, chatA.id],
    visitedProjectIds: [chatB.id],
  });
  assert.equal(returningUrgent.renderedActiveProjectId, chatA.id);
  assert.deepEqual(
    returningUrgent.mountedProjects.map((p) => p.id),
    [chatA.id, chatB.id],
  );
});

test("evicts standalone chat immediately when purged, deleted, or converted to an ordinary project", () => {
  const kept = makeStandalone("chat-a");
  const deleted = makeStandalone("chat-b");
  const converted = makeOrdinary("chat-c");

  const next = updateRecentStandaloneChatIds(
    ["chat-a", "chat-b", "chat-c", "chat-purged"],
    {
      activeProjectId: kept.id,
      closedProjects: [deleted],
      liveChatProjectIds: new Set(["chat-a", "chat-c"]),
      projects: [kept, converted],
    },
  );

  assert.deepEqual(next, ["chat-a"]);
});
