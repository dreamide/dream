import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import {
  createKindFolder,
  createProjectFolder,
  getBotHomesRoot,
  getChatFoldersRoot,
  getKindFolderRoot,
  ManagedFolderError,
  removeKindFolders,
  removeManagedFolders,
  sweepChatFolders,
  sweepKindFolders,
  sweepManagedFolders,
} from "./managed-folders.js";

const OWNER = "0aaaaaa0";
const noGit = async () => null;
const tempHome = () => mkdtempSync(path.join(os.tmpdir(), "dream-managed-"));

test("a kind's folder is named for the Project and seeded", async () => {
  const home = tempHome();
  const { path: folder } = await createKindFolder({
    files: { "a/b.md": "b", "README.md": "hi" },
    findGitTopLevel: noGit,
    home,
    kind: "example.notes",
    name: "Team Notes!",
    owner: OWNER,
    projectId: "1a2b3c4d-rest",
  });
  expect(folder).toBe(
    path.join(
      getKindFolderRoot("example.notes", home),
      "team-notes-1a2b3c4d-0aaaaaa0",
    ),
  );
  expect(readFileSync(path.join(folder, "a", "b.md"), "utf8")).toBe("b");
});

test("a seed file outside the folder, or a built-in kind, is refused", async () => {
  const home = tempHome();
  const options = {
    findGitTopLevel: noGit,
    home,
    kind: "example.notes",
    owner: OWNER,
    projectId: "1a2b3c4d",
  };
  for (const files of [
    { "../escape.md": "x" },
    { "a/../../escape.md": "x" },
    { [path.join(home, "abs.md")]: "x" },
  ]) {
    await expect(createKindFolder({ ...options, files })).rejects.toThrow(
      ManagedFolderError,
    );
  }
  expect(existsSync(path.join(home, "escape.md"))).toBe(false);
  await expect(createKindFolder({ ...options, kind: "chat" })).rejects.toThrow(
    "has no folders",
  );
});

test("a root inside a git checkout is refused", async () => {
  await expect(
    createKindFolder({
      findGitTopLevel: async () => "/repo",
      home: tempHome(),
      kind: "example.notes",
      owner: OWNER,
      projectId: "1a2b3c4d",
    }),
  ).rejects.toMatchObject({ code: "inside-git" });
});

test("only this host's folder for that Project is removed", async () => {
  const home = tempHome();
  const root = getKindFolderRoot("example.notes", home);
  const own = await createKindFolder({
    findGitTopLevel: noGit,
    home,
    kind: "example.notes",
    owner: OWNER,
    projectId: "1a2b3c4d",
  });
  const otherHost = path.join(root, "project-1a2b3c4d-0bbbbbb0");
  const userFolder = path.join(home, "mine");
  mkdirSync(otherHost);
  mkdirSync(userFolder);

  const removed = await removeKindFolders(
    [
      { id: "1a2b3c4d", kind: "example.notes", path: own.path },
      { id: "1a2b3c4d", kind: "example.notes", path: otherHost },
      { id: "9z9z9z9z", kind: "example.notes", path: userFolder },
      // The right name under another kind's root is not this Project's.
      { id: "1a2b3c4d", kind: "example.other", path: own.path },
    ],
    { home, owner: OWNER },
  );
  expect(removed).toEqual([own.path]);
  expect(existsSync(otherHost)).toBe(true);
  expect(existsSync(userFolder)).toBe(true);
});

test("the sweep removes only old, empty folders no Project names", async () => {
  const home = tempHome();
  const make = async (projectId) =>
    (
      await createKindFolder({
        findGitTopLevel: noGit,
        home,
        kind: "example.notes",
        owner: OWNER,
        projectId,
      })
    ).path;
  const empty = await make("aaaaaaaa");
  const full = await make("bbbbbbbb");
  const named = await make("cccccccc");
  writeFileSync(path.join(full, "note.md"), "x");
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  for (const folder of [empty, full, named]) utimesSync(folder, old, old);

  const removed = await sweepKindFolders(
    { listProjectPaths: async () => [named] },
    { home, owner: OWNER },
  );
  expect(removed).toEqual([empty]);
});

test("seed paths that name the same file, or a file and a folder, are refused", async () => {
  const home = tempHome();
  const options = {
    findGitTopLevel: noGit,
    home,
    kind: "example.notes",
    owner: OWNER,
    projectId: "1a2b3c4d",
  };
  for (const files of [
    { "./": "x" },
    { "a.md": "1", "./a.md": "2" },
    { a: "file", "a/b.md": "inside" },
  ]) {
    await expect(createKindFolder({ ...options, files })).rejects.toMatchObject(
      { code: "bad-seed" },
    );
  }
  expect(existsSync(getKindFolderRoot("example.notes", home))).toBe(true);
});

test("a link carrying this host's tag is never removed through", async () => {
  const home = tempHome();
  const root = getKindFolderRoot("example.notes", home);
  mkdirSync(root, { recursive: true });
  const target = path.join(home, "elsewhere");
  mkdirSync(target);
  writeFileSync(path.join(target, "precious.md"), "keep");
  const link = path.join(root, "project-1a2b3c4d-0aaaaaa0");
  symlinkSync(target, link, "junction");
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(target, old, old);

  expect(
    await removeKindFolders(
      [{ id: "1a2b3c4d", kind: "example.notes", path: link }],
      { home, owner: OWNER },
    ),
  ).toEqual([]);
  expect(
    await sweepKindFolders(
      { listProjectPaths: async () => [] },
      { home, owner: OWNER },
    ),
  ).toEqual([]);
  expect(existsSync(path.join(target, "precious.md"))).toBe(true);
});

test("sweepChatFolders and sweepManagedFolders enforce realpath across chat, bot, and client kinds", async () => {
  const home = tempHome();
  const chatRoot = getChatFoldersRoot(home);
  const botRoot = getBotHomesRoot(home);
  const clientRoot = getKindFolderRoot("example.notes", home);
  mkdirSync(chatRoot, { recursive: true });
  mkdirSync(botRoot, { recursive: true });
  mkdirSync(clientRoot, { recursive: true });

  // Symlinked/junctioned chat folder carrying this host's tag must never be swept.
  const outsideTarget = path.join(home, "outside-empty");
  mkdirSync(outsideTarget);
  const chatLink = path.join(chatRoot, "2026-11-16-1a2b3c4d-0aaaaaa0");
  symlinkSync(outsideTarget, chatLink, "junction");
  const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
  utimesSync(outsideTarget, old, old);

  // Real unowned chat, bot, and client folders past grace are swept in one pass.
  const chatReal = await createProjectFolder({
    findGitTopLevel: noGit,
    home,
    kind: "chat",
    now: new Date("2026-11-16T00:00:00Z"),
    owner: OWNER,
    projectId: "deadbeef-rest",
  });
  const botReal = await createProjectFolder({
    findGitTopLevel: noGit,
    home,
    kind: "bot",
    name: "Scout",
    owner: OWNER,
    projectId: "12345678-rest",
  });
  const clientReal = await createProjectFolder({
    findGitTopLevel: noGit,
    home,
    kind: "example.notes",
    name: "Scratch",
    owner: OWNER,
    projectId: "87654321-rest",
  });
  for (const folder of [chatReal.path, botReal.path, clientReal.path]) {
    utimesSync(folder, old, old);
  }

  expect(
    await sweepChatFolders(
      { listProjectPaths: async () => [] },
      { home, owner: OWNER },
    ),
  ).toEqual([chatReal.path]);
  // The linked target was untouched!
  expect(existsSync(outsideTarget)).toBe(true);
  expect(existsSync(chatReal.path)).toBe(false);

  const sweptRest = await sweepManagedFolders(
    { listProjectPaths: async () => [] },
    { home, owner: OWNER },
  );
  expect(sweptRest.sort()).toEqual([botReal.path, clientReal.path].sort());
  expect(existsSync(outsideTarget)).toBe(true);

  // Unified removeManagedFolders handles chat and client kinds together.
  const chatB = await createProjectFolder({
    findGitTopLevel: noGit,
    home,
    kind: "chat",
    now: new Date("2026-11-17T00:00:00Z"),
    owner: OWNER,
    projectId: "aaaaaaaa-rest",
  });
  const clientB = await createProjectFolder({
    findGitTopLevel: noGit,
    home,
    kind: "example.notes",
    name: "Notes",
    owner: OWNER,
    projectId: "bbbbbbbb-rest",
  });
  const removed = await removeManagedFolders(
    [
      { id: "aaaaaaaa-rest", kind: "chat", path: chatB.path },
      { id: "bbbbbbbb-rest", kind: "example.notes", path: clientB.path },
    ],
    { home, owner: OWNER },
  );
  expect(removed.sort()).toEqual([chatB.path, clientB.path].sort());
  expect(existsSync(chatB.path)).toBe(false);
  expect(existsSync(clientB.path)).toBe(false);

  // Bot entries without an explicit id are never removed by removeManagedFolders.
  const botKeep = await createProjectFolder({
    findGitTopLevel: noGit,
    home,
    kind: "bot",
    name: "Keep",
    owner: OWNER,
    projectId: "cccccccc-rest",
  });
  expect(
    await removeManagedFolders([{ kind: "bot", path: botKeep.path }], {
      home,
      owner: OWNER,
    }),
  ).toEqual([]);
  expect(existsSync(botKeep.path)).toBe(true);
});
