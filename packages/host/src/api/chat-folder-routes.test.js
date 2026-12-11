import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { describe, expect, test, vi } from "vitest";
import {
  createChatFolder,
  getChatFolderName,
  getManagedFolderOwner as getChatFolderOwner,
  getChatFoldersRoot,
  moveChatFolder,
  removeChatFolders,
  restoreChatFolder,
  sweepChatFolders,
} from "../host/managed-folders.js";
import {
  convertChatFolder,
  registerChatFolderRoutes,
} from "./chat-folder-routes.js";

const createHome = () => mkdtemp(path.join(os.tmpdir(), "dream-chat-home-"));

const noGit = async () => null;

/** This test host's owner tag; another database's below. */
const OWNER = "0aaaaaa0";
const OTHER_OWNER = "0bbbbbb0";

const create = (home, body, options = {}) => {
  const app = new Hono();
  registerChatFolderRoutes(app, {
    findGitTopLevel: noGit,
    home,
    owner: OWNER,
    ...options,
  });
  return app.request("/api/chat-folders", {
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
    method: "POST",
  });
};

test("names a chat folder after the local date, the Project id's start and its owner", () => {
  expect(
    getChatFolderName(
      "1a2b3c4d-0000-4000-8000-000000000000",
      new Date(2026, 0, 5),
      OWNER,
    ),
  ).toBe(`2026-01-05-1a2b3c4d-${OWNER}`);
});

test("each state database has its own owner tag, however its path is spelled", () => {
  const dev = path.join(os.tmpdir(), "dreamide", "dev.db");
  const installed = path.join(os.tmpdir(), "dreamide", "dream.db");

  expect(getChatFolderOwner(dev)).toMatch(/^[0-9a-f]{8}$/);
  expect(getChatFolderOwner(dev)).not.toBe(getChatFolderOwner(installed));
  expect(
    getChatFolderOwner(path.join(path.dirname(dev), ".", "dev.db") + path.sep),
  ).toBe(getChatFolderOwner(dev));
});

test("creates an empty folder under ~/.dream/chats and returns its path", async () => {
  const home = await createHome();

  const response = await create(home, {
    projectId: "1a2b3c4d-0000-4000-8000-000000000000",
  });

  expect(response.status).toBe(200);
  const { path: folder } = await response.json();
  expect(path.dirname(folder)).toBe(path.join(home, ".dream", "chats"));
  expect(path.basename(folder)).toMatch(
    new RegExp(String.raw`^\d{4}-\d{2}-\d{2}-1a2b3c4d-${OWNER}$`),
  );
  expect((await stat(folder)).isDirectory()).toBe(true);
  expect(await readdir(folder)).toEqual([]);
});

test("distinct Projects get distinct folders; an existing folder is refused", async () => {
  const home = await createHome();
  const now = new Date(2026, 10, 16);

  const first = await createChatFolder({
    findGitTopLevel: noGit,
    home,
    now,
    owner: OWNER,
    projectId: "aaaaaaaa-1",
  });
  const second = await createChatFolder({
    findGitTopLevel: noGit,
    home,
    now,
    owner: OWNER,
    projectId: "bbbbbbbb-1",
  });
  expect(first.path).not.toBe(second.path);

  // Same date and id prefix as `first`: its folder is never handed out again.
  await expect(
    createChatFolder({
      findGitTopLevel: noGit,
      home,
      now,
      owner: OWNER,
      projectId: "aaaaaaaa-2",
    }),
  ).rejects.toMatchObject({ code: "exists" });
});

test("refuses, naming the repository, when the root is inside a git work tree", async () => {
  const home = await createHome();
  const findGitTopLevel = async (folder) => {
    // The root does not exist yet: the check starts from home.
    expect(folder).toBe(home);
    return home;
  };

  const response = await create(
    home,
    { projectId: "1a2b3c4d" },
    { findGitTopLevel },
  );

  expect(response.status).toBe(409);
  expect(await response.text()).toContain(home);
  await expect(stat(getChatFoldersRoot(home))).rejects.toMatchObject({
    code: "ENOENT",
  });
});

test("the default check finds a real git repository around the root", async () => {
  const home = await createHome();
  try {
    execFileSync("git", ["init", "-q", home]);
  } catch {
    return; // No git on this machine: nothing to find.
  }
  await mkdir(path.join(home, ".dream"));

  await expect(
    createChatFolder({ home, owner: OWNER, projectId: "1a2b3c4d" }),
  ).rejects.toMatchObject({ code: "inside-git" });
});

test("a projectId that cannot name a folder is rejected", async () => {
  const home = await createHome();

  for (const projectId of ["../escape", "short", ""]) {
    const response = await create(home, { projectId });
    expect(response.status).toBe(400);
  }
});

describe("sweeping chat folders", () => {
  const HOUR = 60 * 60 * 1000;
  const catalogOf = (paths) => ({
    list: async () => ({ projects: paths.map((path) => ({ path })) }),
  });
  const sweep = (catalog, options) =>
    sweepChatFolders(catalog, { owner: OWNER, ...options });
  /** A folder named `name` and tagged `owner` (this host's; null for none). */
  const folderIn = async (home, name, files = [], owner = OWNER) => {
    const folder = path.join(
      getChatFoldersRoot(home),
      owner ? `${name}-${owner}` : name,
    );
    await mkdir(folder, { recursive: true });
    for (const file of files) {
      const target = path.join(folder, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "x");
    }
    return folder;
  };
  const exists = (folder) =>
    stat(folder).then(
      () => true,
      () => false,
    );

  test("removes empty and node_modules-only folders no Project owns", async () => {
    const home = await createHome();
    const empty = await folderIn(home, "2026-11-01-aaaaaaaa");
    const modules = await folderIn(home, "2026-11-01-bbbbbbbb", [
      "node_modules/pkg/index.js",
    ]);

    const removed = await sweep(catalogOf([]), {
      home,
      now: Date.now() + 2 * HOUR,
    });

    expect(removed.sort()).toEqual([empty, modules].sort());
    expect(await exists(empty)).toBe(false);
    expect(await exists(modules)).toBe(false);
  });

  test("keeps a folder holding anything else, even with no Project", async () => {
    const home = await createHome();
    const kept = await folderIn(home, "2026-11-01-cccccccc", [
      "notes.md",
      "node_modules/pkg/index.js",
    ]);

    await sweep(catalogOf([]), { home, now: Date.now() + 2 * HOUR });

    expect(await exists(kept)).toBe(true);
  });

  test("never removes a folder a Project owns, standalone or promoted", async () => {
    const home = await createHome();
    const owned = await folderIn(home, "2026-11-01-dddddddd");

    await sweep(catalogOf([owned]), {
      home,
      now: Date.now() + 2 * HOUR,
    });

    expect(await exists(owned)).toBe(true);
  });

  test("never removes another database's folders, or untagged ones", async () => {
    const home = await createHome();
    // The installed app's empty chat, which this host's catalog never lists.
    const other = await folderIn(home, "2026-11-01-abababab", [], OTHER_OWNER);
    const untagged = await folderIn(home, "2026-11-01-cdcdcdcd", [], null);

    const removed = await sweep(catalogOf([]), {
      home,
      now: Date.now() + 2 * HOUR,
    });

    expect(removed).toEqual([]);
    expect(await exists(other)).toBe(true);
    expect(await exists(untagged)).toBe(true);
  });

  test("skips folders younger than the grace period", async () => {
    const home = await createHome();
    const fresh = await folderIn(home, "2026-11-16-eeeeeeee");

    expect(await sweep(catalogOf([]), { home })).toEqual([]);
    expect(await exists(fresh)).toBe(true);
  });

  test("does not follow a symlink out of the root", async () => {
    const home = await createHome();
    const outside = await mkdtemp(path.join(os.tmpdir(), "dream-outside-"));
    await mkdir(getChatFoldersRoot(home), { recursive: true });
    const link = path.join(
      getChatFoldersRoot(home),
      `2026-11-01-ffffffff-${OWNER}`,
    );
    try {
      await symlink(outside, link, "junction");
    } catch {
      return; // No permission to make links here.
    }

    await sweep(catalogOf([]), { home, now: Date.now() + 2 * HOUR });

    expect(await exists(outside)).toBe(true);
  });

  test("a missing root is nothing to sweep", async () => {
    const home = await createHome();
    expect(await sweep(catalogOf([]), { home })).toEqual([]);
  });
});

describe("restoring a missing chat folder", () => {
  test("recreates a chat folder that was removed", async () => {
    const home = await createHome();
    const folder = path.join(getChatFoldersRoot(home), "2026-11-17-5a7c6b98");

    expect(await restoreChatFolder(folder, { home })).toBe(true);
    expect((await stat(folder)).isDirectory()).toBe(true);
    expect(await readdir(folder)).toEqual([]);
    // Already there: nothing to do.
    expect(await restoreChatFolder(folder, { home })).toBe(false);
  });

  test("never makes a folder outside the root or deeper inside it", async () => {
    const home = await createHome();
    const root = getChatFoldersRoot(home);
    const paths = [
      path.join(home, "projects", "app"),
      path.join(root, "2026-11-17-aaaaaaaa", "nested"),
      path.join(root, "2026-11-17-aaaaaaaa", "..", "..", "escape"),
      root,
      "",
    ];

    for (const projectPath of paths) {
      expect(await restoreChatFolder(projectPath, { home })).toBe(false);
    }
    await expect(stat(root)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("removing purged chats' folders", () => {
  const remove = (folders, home) =>
    removeChatFolders(folders, { home, owner: OWNER });
  const folderAt = async (folder, files = []) => {
    await mkdir(folder, { recursive: true });
    for (const file of files) {
      const target = path.join(folder, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, "x");
    }
    return folder;
  };
  const exists = (folder) =>
    stat(folder).then(
      () => true,
      () => false,
    );

  test("removes this host's chat folder with everything in it", async () => {
    const home = await createHome();
    const folder = await folderAt(
      path.join(getChatFoldersRoot(home), `2026-11-01-aaaaaaaa-${OWNER}`),
      ["notes.md", "src/app.ts"],
    );

    expect(await remove([folder], home)).toEqual([folder]);
    expect(await exists(folder)).toBe(false);
  });

  test("never removes anything that is not one of this host's chat folders", async () => {
    const home = await createHome();
    const root = getChatFoldersRoot(home);
    const project = await folderAt(path.join(home, "projects", "app"), [
      "index.ts",
    ]);
    const otherDatabase = await folderAt(
      path.join(root, `2026-11-01-bbbbbbbb-${OTHER_OWNER}`),
      ["kept.md"],
    );
    const untagged = await folderAt(path.join(root, "2026-11-01-cccccccc"), [
      "kept.md",
    ]);
    const nested = await folderAt(
      path.join(root, `2026-11-01-dddddddd-${OWNER}`, `inner-${OWNER}`),
      ["kept.md"],
    );
    const candidates = [
      project,
      otherDatabase,
      untagged,
      nested,
      root,
      path.join(root, "..", `2026-11-01-eeeeeeee-${OWNER}`),
    ];

    expect(await remove(candidates, home)).toEqual([]);
    for (const folder of [project, otherDatabase, untagged, nested]) {
      expect(await exists(folder)).toBe(true);
    }
  });

  test("leaves a folder a Project still names", async () => {
    const home = await createHome();
    const folder = await folderAt(
      path.join(getChatFoldersRoot(home), `2026-11-01-a1-b2c3-${OWNER}`),
      ["notes.md"],
    );

    expect(
      await removeChatFolders([folder], {
        claimed: async () => [folder],
        home,
        owner: OWNER,
      }),
    ).toEqual([]);
    expect(await exists(folder)).toBe(true);
    // Unclaimed, a name whose id part has a hyphen is still a chat folder.
    expect(await remove([folder], home)).toEqual([folder]);
  });

  test("never follows a symlink named like a chat folder", async () => {
    const home = await createHome();
    const target = await folderAt(path.join(home, "projects", "linked"), [
      "index.ts",
    ]);
    const link = path.join(
      getChatFoldersRoot(home),
      `2026-11-01-ffffffff-${OWNER}`,
    );
    await mkdir(path.dirname(link), { recursive: true });
    try {
      await symlink(target, link, "junction");
    } catch {
      return; // No permission to make links here.
    }

    expect(await remove([link], home)).toEqual([]);
    expect(await exists(path.join(target, "index.ts"))).toBe(true);
  });
});

describe("converting a chat into a project", () => {
  const chatFolder = async (home, files = ["notes.md"]) => {
    const folder = path.join(
      getChatFoldersRoot(home),
      `2026-11-01-aaaaaaaa-${OWNER}`,
    );
    await mkdir(folder, { recursive: true });
    for (const file of files) {
      const target = path.join(folder, file);
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, file);
    }
    return folder;
  };
  const exists = (folder) =>
    stat(folder).then(
      () => true,
      () => false,
    );
  const fakeCatalog = (project, extra = {}) => {
    const applied = [];
    return {
      applied,
      catalog: {
        applyChanges: vi.fn(async (changes) => {
          applied.push(changes);
          return { conflicts: [], projectIds: [project.id] };
        }),
        list: async () => ({
          awaitingApprovalChatIds: [],
          chats: [{ id: "chat-1", projectId: project.id }],
          projects: [project],
          runningChatIds: [],
          ...extra,
        }),
      },
    };
  };
  const noCheckpoints = async () => {};
  const chatProject = (
    folder,
    standalone = { createdAt: "x", kind: "chat" },
  ) => ({
    id: "project-1",
    name: "Chat",
    path: folder,
    standalone,
  });

  test("moves the folder, files and all, and re-points the Project", async () => {
    const home = await createHome();
    const folder = await chatFolder(home, ["notes.md", "src/app.ts"]);
    await mkdir(path.join(home, "code"));
    const { applied, catalog } = fakeCatalog(chatProject(folder));

    const result = await convertChatFolder(
      { destination: "~/code/notes", projectId: "project-1" },
      { catalog, home, moveCheckpoints: noCheckpoints, owner: OWNER },
    );

    const target = path.join(home, "code", "notes");
    expect(result.path).toBe(target);
    expect(await exists(folder)).toBe(false);
    expect(await readFile(path.join(target, "src", "app.ts"), "utf8")).toBe(
      "src/app.ts",
    );
    expect(applied).toEqual([
      {
        projects: [
          {
            id: "project-1",
            name: "notes",
            path: target,
            standalone: null,
          },
        ],
      },
    ]);
  });

  test("a legacy chat Project without a kind converts too; another kind does not", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const legacy = fakeCatalog(chatProject(folder, { createdAt: "x" }));
    await convertChatFolder(
      { destination: "~/legacy", projectId: "project-1" },
      {
        catalog: legacy.catalog,
        home,
        moveCheckpoints: noCheckpoints,
        owner: OWNER,
      },
    );
    expect(await exists(path.join(home, "legacy", "notes.md"))).toBe(true);

    const other = fakeCatalog(
      chatProject(path.join(home, "legacy"), {
        createdAt: "x",
        kind: "example.notes",
      }),
    );
    await expect(
      convertChatFolder(
        { destination: "~/notes", projectId: "project-1" },
        {
          catalog: other.catalog,
          home,
          moveCheckpoints: noCheckpoints,
          owner: OWNER,
        },
      ),
    ).rejects.toMatchObject({ httpStatus: 404 });
  });

  test("refuses while one of its chats has a turn going, moving nothing", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const starting = fakeCatalog(chatProject(folder));
    await expect(
      convertChatFolder(
        { destination: "~/busy", projectId: "project-1" },
        {
          busyChatIds: () => ["chat-1"],
          catalog: starting.catalog,
          home,
          moveCheckpoints: noCheckpoints,
          owner: OWNER,
        },
      ),
    ).rejects.toMatchObject({ httpStatus: 409 });
    for (const extra of [
      { runningChatIds: ["chat-1"] },
      { awaitingApprovalChatIds: ["chat-1"] },
    ]) {
      const { applied, catalog } = fakeCatalog(chatProject(folder), extra);
      await expect(
        convertChatFolder(
          { destination: "~/busy", projectId: "project-1" },
          { catalog, home, moveCheckpoints: noCheckpoints, owner: OWNER },
        ),
      ).rejects.toMatchObject({ httpStatus: 409 });
      expect(applied).toEqual([]);
    }
    expect(await exists(folder)).toBe(true);
    expect(await exists(path.join(home, "busy"))).toBe(false);
  });

  test("refuses a destination that exists, has no parent, or is in the chats root", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    await mkdir(path.join(home, "taken"));
    const refuse = (destination, code) =>
      expect(
        moveChatFolder(folder, destination, { home, owner: OWNER }),
      ).rejects.toMatchObject({ code });

    await refuse("~/taken", "exists");
    await refuse("~/missing/notes", "no-parent");
    await refuse(path.join(getChatFoldersRoot(home), "kept"), "inside-chats");
    await refuse(path.join(folder, "inner"), "inside-chats");
    expect(await exists(path.join(folder, "notes.md"))).toBe(true);
  });

  test("a parent linked into the chats root is refused; a name starting with dots is not", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const link = path.join(home, "linked");
    try {
      await symlink(getChatFoldersRoot(home), link, "junction");
    } catch {
      return; // No permission to make links here.
    }
    await expect(
      moveChatFolder(folder, "~/linked/escaped", { home, owner: OWNER }),
    ).rejects.toMatchObject({ code: "inside-chats" });

    const dotted = await moveChatFolder(folder, "~/..notes", {
      home,
      owner: OWNER,
    });
    await dotted.commit();
    expect(await exists(path.join(home, "..notes", "notes.md"))).toBe(true);
  });

  test("never moves a folder that is not one of this host's chat folders", async () => {
    const home = await createHome();
    const project = path.join(home, "projects", "app");
    await mkdir(project, { recursive: true });
    const other = path.join(
      getChatFoldersRoot(home),
      `2026-11-01-aaaaaaaa-${OTHER_OWNER}`,
    );
    await mkdir(other, { recursive: true });
    for (const folder of [project, other]) {
      await expect(
        moveChatFolder(folder, "~/moved", { home, owner: OWNER }),
      ).rejects.toMatchObject({ code: "not-chat-folder" });
      expect(await exists(folder)).toBe(true);
    }
  });

  test("across devices it copies, then removes the chat folder", async () => {
    const home = await createHome();
    const folder = await chatFolder(home, ["notes.md", "deep/a/b.txt"]);
    const crossDevice = async () => {
      throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
    };

    const moved = await moveChatFolder(folder, "~/copied", {
      home,
      move: crossDevice,
      owner: OWNER,
    });

    // The original stays until the move is committed.
    expect(await exists(path.join(folder, "notes.md"))).toBe(true);
    expect(
      await readFile(path.join(moved.path, "deep", "a", "b.txt"), "utf8"),
    ).toBe("deep/a/b.txt");
    await moved.commit();
    expect(await exists(folder)).toBe(false);

    // Undone instead, only the copy goes.
    const again = await chatFolder(home);
    const undone = await moveChatFolder(again, "~/copied-again", {
      home,
      move: crossDevice,
      owner: OWNER,
    });
    await undone.moveBack();
    expect(await exists(path.join(again, "notes.md"))).toBe(true);
    expect(await exists(path.join(home, "copied-again"))).toBe(false);
  });

  test("a purge leaves a chat folder alone while it is being moved", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const crossDevice = async () => {
      throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
    };
    const moving = await moveChatFolder(folder, "~/moving", {
      home,
      move: crossDevice,
      owner: OWNER,
    });
    expect(await removeChatFolders([folder], { home, owner: OWNER })).toEqual(
      [],
    );
    await expect(
      moveChatFolder(folder, "~/twice", { home, owner: OWNER }),
    ).rejects.toMatchObject({ code: "in-use" });

    await moving.moveBack();
    expect(await removeChatFolders([folder], { home, owner: OWNER })).toEqual([
      folder,
    ]);
  });

  test("across devices a destination that appears meanwhile is refused and kept", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const theirs = path.join(home, "raced");
    const racing = async () => {
      await mkdir(theirs);
      await writeFile(path.join(theirs, "theirs.txt"), "keep");
      throw Object.assign(new Error("cross-device"), { code: "EXDEV" });
    };

    await expect(
      moveChatFolder(folder, "~/raced", { home, move: racing, owner: OWNER }),
    ).rejects.toMatchObject({ code: "exists" });
    expect(await readFile(path.join(theirs, "theirs.txt"), "utf8")).toBe(
      "keep",
    );
    expect(await exists(path.join(folder, "notes.md"))).toBe(true);
  });

  test("a folder in use is reported and left where it was", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const busy = async () => {
      throw Object.assign(new Error("busy"), { code: "EBUSY" });
    };
    await expect(
      moveChatFolder(folder, "~/notes", { home, move: busy, owner: OWNER }),
    ).rejects.toMatchObject({ code: "in-use" });
    expect(await exists(path.join(folder, "notes.md"))).toBe(true);
  });

  test("a destination another Project names, or a catalog that declines it, moves back", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const claimed = fakeCatalog(chatProject(folder), {
      projects: [
        chatProject(folder),
        { id: "other", path: path.join(home, "notes"), standalone: null },
      ],
    });
    await expect(
      convertChatFolder(
        { destination: "~/notes", projectId: "project-1" },
        {
          catalog: claimed.catalog,
          home,
          moveCheckpoints: noCheckpoints,
          owner: OWNER,
        },
      ),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(claimed.applied).toEqual([]);
    expect(await exists(path.join(folder, "notes.md"))).toBe(true);

    const declined = fakeCatalog(chatProject(folder));
    declined.catalog.applyChanges.mockResolvedValueOnce({
      conflicts: [{ existingId: "other", id: "project-1" }],
      projectIds: [],
    });
    await expect(
      convertChatFolder(
        { destination: "~/notes", projectId: "project-1" },
        {
          catalog: declined.catalog,
          home,
          moveCheckpoints: noCheckpoints,
          owner: OWNER,
        },
      ),
    ).rejects.toMatchObject({ httpStatus: 409 });
    expect(await exists(path.join(folder, "notes.md"))).toBe(true);
    expect(await exists(path.join(home, "notes"))).toBe(false);
  });

  test("the Project's checkpoints follow its folder", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const { catalog } = fakeCatalog(chatProject(folder));
    const moveCheckpoints = vi.fn(async () => true);

    const result = await convertChatFolder(
      { destination: "~/notes", projectId: "project-1" },
      { catalog, home, moveCheckpoints, owner: OWNER },
    );

    expect(moveCheckpoints).toHaveBeenCalledWith(folder, result.path);
  });

  test("when the catalog refuses the change the folder moves back", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    const { catalog } = fakeCatalog(chatProject(folder));
    catalog.applyChanges.mockRejectedValueOnce(new Error("disk full"));

    await expect(
      convertChatFolder(
        { destination: "~/notes", projectId: "project-1" },
        { catalog, home, moveCheckpoints: noCheckpoints, owner: OWNER },
      ),
    ).rejects.toThrow("disk full");
    expect(await exists(path.join(folder, "notes.md"))).toBe(true);
    expect(await exists(path.join(home, "notes"))).toBe(false);
  });

  test("the route answers with the new path, or 409 for a taken destination", async () => {
    const home = await createHome();
    const folder = await chatFolder(home);
    await mkdir(path.join(home, "taken"));
    const { catalog } = fakeCatalog(chatProject(folder));
    const app = new Hono();
    registerChatFolderRoutes(app, {
      catalog,
      home,
      moveCheckpoints: noCheckpoints,
      owner: OWNER,
    });
    const post = (destination) =>
      app.request("/api/chat-folders/convert", {
        body: JSON.stringify({ destination, projectId: "project-1" }),
        headers: { "Content-Type": "application/json" },
        method: "POST",
      });

    expect((await post("~/taken")).status).toBe(409);
    const response = await post("~/notes");
    expect(response.status).toBe(200);
    expect((await response.json()).path).toBe(path.join(home, "notes"));
  });
});
