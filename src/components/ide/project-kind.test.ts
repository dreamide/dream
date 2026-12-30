import assert from "node:assert/strict";
import { test } from "vitest";
import type { ProjectStandaloneInfo } from "@/types/ide";
import {
  isNamedProject,
  isOrdinaryProject,
  lastUsedOrdinaryProject,
  rightPanelViewFor,
  shellViewOf,
} from "./project-kind";

const chat: ProjectStandaloneInfo = {
  createdAt: "2026-01-01T00:00:00Z",
  kind: "chat",
};

const collection: ProjectStandaloneInfo = {
  createdAt: "2026-01-01T00:00:00Z",
  kind: "dream.image",
};

const project = (
  id: string,
  lastUsedAt: string | null,
  standalone: ProjectStandaloneInfo | null = null,
) => ({ id, lastUsedAt, standalone });

test("shellViewOf places each kind of Project in its view", () => {
  assert.equal(shellViewOf(project("c", null, chat)), "chats");
  assert.equal(shellViewOf(project("p", null)), "code");
});

test("shellViewOf puts the new-project page in the Code view", () => {
  assert.equal(shellViewOf(null), "code");
  assert.equal(shellViewOf(undefined), "code");
});

test("lastUsedOrdinaryProject returns the ordinary Project used last", () => {
  const projects = [
    project("old", "2026-03-01T10:00:00Z"),
    project("chat", "2026-03-05T10:00:00Z", chat),
    project("recent", "2026-03-02T10:00:00+02:00"),
  ];
  assert.equal(lastUsedOrdinaryProject(projects)?.id, "recent");
});

test("lastUsedOrdinaryProject compares instants, not offset strings", () => {
  const projects = [
    // 08:00Z, later than the next one despite the smaller wall clock.
    project("later", "2026-03-02T10:00:00+02:00"),
    project("earlier", "2026-03-02T09:00:00+02:00"),
  ];
  assert.equal(lastUsedOrdinaryProject(projects)?.id, "later");
});

test("lastUsedOrdinaryProject prefers the later one in the list on a tie or with no time", () => {
  assert.equal(
    lastUsedOrdinaryProject([project("a", null), project("b", null)])?.id,
    "b",
  );
  assert.equal(
    lastUsedOrdinaryProject([
      project("a", "2026-03-02T10:00:00Z"),
      project("b", "2026-03-02T10:00:00Z"),
    ])?.id,
    "b",
  );
});

test("lastUsedOrdinaryProject is null with only standalone Projects open", () => {
  assert.equal(lastUsedOrdinaryProject([project("c", null, chat)]), null);
  assert.equal(lastUsedOrdinaryProject([]), null);
});

test("a collection is named, shows in the Imagine view and has no Git panel", () => {
  const images = project("i", null, collection);
  assert.equal(shellViewOf(images), "imagine");
  assert.equal(isNamedProject(images), true);
  assert.equal(isNamedProject(project("c", null, chat)), false);
  assert.equal(isOrdinaryProject(images), false);
  assert.equal(rightPanelViewFor(images, "git"), "explorer");
});
