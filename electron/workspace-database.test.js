import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { desktopProfile } from "./desktop-profile.js";
import mixed from "./fixtures/mixed-workspace.json" with { type: "json" };
import { isolateWorkspace } from "./workspace-database.js";
import {
  closeWorkspaceDatabase,
  loadPersistedState,
  localLegacyState,
  writeWorkspace,
} from "./workspace-state.js";

const a = { hostId: "host_a", fingerprint: "SHA256:a" };
const b = { hostId: "host_a", fingerprint: "SHA256:b" };
function setup({ onTestFinished }) {
  const dir = mkdtempSync(path.join(tmpdir(), "dream-layout-"));
  onTestFinished(() => {
    closeWorkspaceDatabase();
    rmSync(dir, { force: true, recursive: true, maxRetries: 5 });
  });
  const profile = desktopProfile(path.join(dir, "workspace.db"));
  const load = (databasePath = profile.localPath) => {
    try {
      return loadPersistedState({ databasePath });
    } finally {
      closeWorkspaceDatabase();
    }
  };
  const write = (changes, databasePath = profile.localPath) => {
    try {
      writeWorkspace("workspace-changes", changes, { databasePath });
    } finally {
      closeWorkspaceDatabase();
    }
  };
  const seed = (
    rows = mixed.workspaceProjects,
    connections = mixed.hostConnections,
  ) =>
    write({
      upsertRows: rows,
      config: {
        hostConnections: connections,
        activeProjectId: mixed.activeProjectId,
        "settings.locale": "ja",
        "settings.sshHosts": mixed.settings.sshHosts,
      },
      savedPrompts: mixed.savedPrompts,
    });
  return { profile, seed, load, write };
}

test("interrupted upgrade, backup restore and Local to A to B to Local", ({
  onTestFinished,
}) => {
  const { profile, seed, load, write } = setup({ onTestFinished });
  seed();
  const before = load();
  expect(() =>
    isolateWorkspace({
      profile,
      beforeReplace: () => {
        throw new Error("interrupted");
      },
    }),
  ).toThrow("interrupted");
  expect(load()).toEqual(before);
  const backup = isolateWorkspace({ profile });
  const restore = path.join(path.dirname(profile.localPath), "restore.db");
  copyFileSync(backup, restore);
  expect(load(restore)).toEqual(before);
  const local = load();
  expect(local.workspaceProjects).toEqual(mixed.workspaceProjects.slice(1));
  expect(local.activeProjectId).toBe("local-project");
  expect(local.settings).toEqual({ locale: "ja" });
  expect(local.savedPrompts).toEqual(before.savedPrompts);
  expect(profile.read()).toEqual({ kind: "local" });
  const install = profile.installId();
  for (const identity of [a, b]) {
    profile.save({
      kind: "external",
      origin: "https://dream.example",
      identity,
      credentialId: "reference",
      token: "never persist",
    });
    expect(
      readFileSync(`${profile.localPath}.desktop.json`, "utf8"),
    ).not.toContain("never persist");
    const file = profile.workspacePath(identity);
    isolateWorkspace({ profile, identity });
    const external = load(file);
    expect(external.workspaceProjects).toHaveLength(identity === a ? 1 : 0);
    expect(external.savedPrompts).toEqual([]);
    if (identity === a)
      expect(external.workspaceProjects[0]).toMatchObject({
        snapshot: {},
        projectId: "remote",
        ui: mixed.workspaceProjects[0].ui,
      });
    write({ config: { activeProjectId: identity.hostId } }, file);
    expect(isolateWorkspace({ profile, identity })).toBeNull();
    expect(load(file).activeProjectId).toBe(identity.hostId);
  }
  expect(profile.workspacePath(a)).not.toBe(profile.workspacePath(b));
  expect(load(profile.workspacePath(a)).workspaceProjects).toHaveLength(1);
  profile.save({ kind: "local" });
  expect(profile.installId()).toBe(install);
  expect(isolateWorkspace({ profile })).toBeNull();
  expect(() => write({ upsertRows: mixed.workspaceProjects })).toThrow(
    /Foreign/,
  );
  expect(load()).toEqual(local);
});

test.for([
  "local",
  "remote",
  "collision",
  "ambiguous",
])("%s workspace upgrade", (mode, { onTestFinished }) => {
  const { profile, seed, load } = setup({ onTestFinished });
  const [remote, local] = mixed.workspaceProjects;
  seed(
    mode === "remote"
      ? [remote]
      : mode === "local"
        ? [local]
        : [{ ...remote, projectId: local.projectId }, local],
    mode === "ambiguous"
      ? [...mixed.hostConnections, ...mixed.hostConnections]
      : [],
  );
  isolateWorkspace({ profile });
  expect(load().workspaceProjects).toEqual(mode === "remote" ? [] : [local]);
  isolateWorkspace({ profile, identity: a });
  expect(load(profile.workspacePath(a)).workspaceProjects).toEqual([]);
});

test("a legacy remote project cannot win deduplication or donate transcripts", () => {
  const local = { id: "same", path: "/same" };
  const result = localLegacyState({
    projects: [{ ...local, hostId: "box" }, local],
    chats: [{ id: "c", projectId: "same" }],
    messagesByChatId: { c: [{ text: "remote" }] },
  });
  expect(result.projects).toEqual([local]);
  expect(result.chats).toEqual([]);
  expect(result.messagesByChatId).toEqual({});
});

test("a copied workspace is refused before another identity can write it", ({
  onTestFinished,
}) => {
  const { profile } = setup({ onTestFinished });
  isolateWorkspace({ profile, identity: a });
  copyFileSync(profile.workspacePath(a), profile.workspacePath(b));
  expect(() => isolateWorkspace({ profile, identity: b })).toThrow(
    /another Host/,
  );
});
