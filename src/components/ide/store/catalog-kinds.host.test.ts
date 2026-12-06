// Several clients on one real host, each with Projects of its own kind and
// App data of its own: a client is sent only the kinds it names, on the
// catalog request and on the host socket, and nothing one client writes
// erases what another keeps.
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApiClient, createHttpTransport } from "@/lib/api-client";
import { SHOWN_PROJECT_KINDS } from "@/lib/host-socket";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import { createHost } from "../../../../electron/host/index.js";
import { getKindFolderRoot } from "../../../../electron/host/managed-folders.js";
import {
  decodePersistedState,
  encodePersistedState,
  mergeWorkspaceAndCatalog,
} from "../../../../electron/shared/persisted-state-codec.js";
import { createCatalogSync } from "./catalog-sync";

const TOKEN = "test-token";
let host: Awaited<ReturnType<typeof createHost>> | null = null;
let base = "";
let home = "";
const previousHome = {
  HOME: process.env.HOME,
  USERPROFILE: process.env.USERPROFILE,
};

beforeAll(async () => {
  // Managed folders go under the home directory: a temporary one here.
  home = mkdtempSync(path.join(os.tmpdir(), "dream-kinds-home-"));
  process.env.HOME = home;
  process.env.USERPROFILE = home;
  host = createHost({
    dataDirectory: mkdtempSync(path.join(os.tmpdir(), "dream-kinds-")),
  });
  const port = await host.listen({ apiToken: TOKEN, port: 0 });
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await host?.close();
  process.env.HOME = previousHome.HOME;
  process.env.USERPROFILE = previousHome.USERPROFILE;
});

const post = async (route: string, body: unknown, method = "POST") => {
  const response = await fetch(`${base}${route}`, {
    body: JSON.stringify(body),
    headers: {
      "Content-Type": "application/json",
      "x-dream-api-token": TOKEN,
      "x-dream-client-id": "test",
    },
    method,
  });
  const json = await response.json();
  if (!response.ok) throw new Error(JSON.stringify(json));
  return json;
};

type RawProject = Record<string, unknown> & { id: string };
type Listing = {
  projects: RawProject[];
  chats: { id: string; projectId: string }[];
};

const listCatalog = (kinds?: string[]): Promise<Listing> =>
  post("/api/catalog", kinds ? { kinds } : {});

const storedProject = async (id: string) =>
  (await listCatalog(["chat", "bot", "folder", "example.notes"])).projects.find(
    (project) => project.id === id,
  );

/** A host socket that names `kinds` (none: the host's defaults). */
const watch = async (kinds?: string[], cursor: unknown = null) => {
  const { ticket } = await post(
    "/api/host-socket-ticket",
    kinds ? { kinds } : {},
  );
  const socket = new WebSocket(
    `${base.replace("http", "ws")}/api/host-socket?ticket=${ticket}`,
  );
  const events: Record<string, unknown>[] = [];
  let last: unknown = cursor;
  socket.addEventListener("message", (message) => {
    const data = JSON.parse(String(message.data));
    if (data.channel !== "catalog") return;
    if (data.type === "event") {
      events.push(data.event);
      last = { epoch: data.epoch, seq: data.seq };
    }
    if (data.type === "reset") last = { epoch: data.epoch, seq: data.seq };
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", reject, { once: true });
  });
  socket.send(
    JSON.stringify({
      channel: "host",
      type: "resume",
      cursors: { catalog: cursor, terminal: [] },
    }),
  );
  return { close: () => socket.close(), cursor: () => last, events };
};

const until = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Timed out waiting.");
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

const rawProject = (id: string, projectPath: string) => ({
  ...createProjectConfig(projectPath, DEFAULT_SETTINGS),
  id,
});

test("two clients' App data on one Project both survive each one's rename", async () => {
  const projectPath = path.join(home, "shared");
  const project = rawProject("shared-project-1", projectPath);
  await post("/api/catalog/changes", {
    projects: [{ ...project, app: { "example.a": { pinned: [1, 2] } } }],
  });
  await post("/api/catalog/changes", {
    projects: [{ ...project, app: { "example.b": { color: "teal" } } }],
  });

  // Each renames it, knowing nothing of the other's key.
  await post("/api/catalog/changes", {
    projects: [{ ...project, name: "Renamed by A" }],
  });
  await post("/api/catalog/changes", {
    projects: [{ ...project, name: "Renamed by B", app: {} }],
  });

  const stored = await storedProject(project.id);
  expect(stored?.name).toBe("Renamed by B");
  expect(stored?.app).toEqual({
    "example.a": { pinned: [1, 2] },
    "example.b": { color: "teal" },
  });

  // Null removes one key only.
  await post("/api/catalog/changes", {
    projects: [{ ...project, app: { "example.a": null } }],
  });
  expect((await storedProject(project.id))?.app).toEqual({
    "example.b": { color: "teal" },
  });
});

test("a Project of another kind is listed and announced only to clients that name its kind", async () => {
  const plainClient = await watch();
  const chatClient = await watch(["chat"]);
  const notesClient = await watch(["example.notes"]);

  const notes = {
    ...rawProject("notes-project-1", path.join(home, "notes-a")),
    standalone: { createdAt: new Date().toISOString(), kind: "example.notes" },
  };
  const noteChat = {
    createdAt: new Date().toISOString(),
    id: "note-chat-1",
    projectId: notes.id,
    title: "A note",
  };
  await post("/api/catalog/changes", { chats: [noteChat], projects: [notes] });
  await post(
    "/api/catalog/transcript",
    {
      chatId: noteChat.id,
      messages: [
        { id: "m1", parts: [{ text: "hi", type: "text" }], role: "user" },
      ],
    },
    "PUT",
  );

  await until(() =>
    notesClient.events.some((event) => event.kind === "transcript"),
  );
  await settle();
  for (const client of [plainClient, chatClient]) {
    expect(JSON.stringify(client.events)).not.toContain(notes.id);
    expect(JSON.stringify(client.events)).not.toContain(noteChat.id);
  }
  expect(
    notesClient.events.some(
      (event) =>
        event.kind === "changes" &&
        (event.projects as RawProject[]).some((p) => p.id === notes.id),
    ),
  ).toBe(true);

  for (const kinds of [undefined, ["chat"]]) {
    const listing = await listCatalog(kinds);
    expect(listing.projects.map((p) => p.id)).not.toContain(notes.id);
    expect(listing.chats.map((c) => c.id)).not.toContain(noteChat.id);
  }
  const listing = await listCatalog(["example.notes"]);
  expect(listing.projects.map((p) => p.id)).toEqual([notes.id]);
  expect(listing.chats.map((c) => c.id)).toEqual([noteChat.id]);

  // A resumed channel replays only what each client sees.
  const plainCursor = { ...(plainClient.cursor() as object) };
  const chatCursor = { ...(chatClient.cursor() as object) };
  const notesCursor = { ...(notesClient.cursor() as object) };
  plainClient.close();
  chatClient.close();
  notesClient.close();
  await post("/api/catalog/changes", {
    projects: [{ ...notes, name: "Renamed notes" }],
  });
  const resumedPlain = await watch(undefined, plainCursor);
  const resumedChat = await watch(["chat"], chatCursor);
  const resumedNotes = await watch(["example.notes"], notesCursor);
  await until(() => resumedNotes.events.length > 0);
  await settle();
  expect(JSON.stringify(resumedPlain.events)).not.toContain(notes.id);
  expect(JSON.stringify(resumedChat.events)).not.toContain(notes.id);
  expect(resumedNotes.events).toHaveLength(1);
  resumedPlain.close();
  resumedChat.close();
  resumedNotes.close();
});

test("a change that would give a Project another kind leaves its kind", async () => {
  const notes = {
    ...rawProject("notes-project-2", path.join(home, "notes-b")),
    standalone: {
      createdAt: "2026-12-05T00:00:00.000Z",
      kind: "example.notes",
    },
  };
  await post("/api/catalog/changes", { projects: [notes] });
  // A client released before kinds would decode it as a standalone chat.
  await post("/api/catalog/changes", {
    projects: [{ ...notes, standalone: { createdAt: "x", kind: "chat" } }],
  });
  await post("/api/catalog/changes", {
    projects: [{ ...notes, standalone: null }],
  });
  expect((await storedProject(notes.id))?.standalone).toEqual(notes.standalone);
});

test("Dream's views, against a host with a Project of another kind, show none of it and leave it intact", async () => {
  const notes = {
    ...rawProject("notes-project-3", path.join(home, "notes-c")),
    app: { "example.notes": { order: ["b", "a"] } },
    standalone: {
      createdAt: "2026-12-05T00:00:00.000Z",
      kind: "example.notes",
    },
  };
  const ordinary = {
    ...rawProject("ordinary-project-3", path.join(home, "ordinary")),
    app: { "example.notes": { linked: true } },
  };
  await post("/api/catalog/changes", { projects: [notes, ordinary] });
  const notesBefore = await storedProject(notes.id);

  // Dream loads the catalog as its store does, then renames the ordinary
  // Project and saves through its catalog sync.
  const api = createApiClient(
    createHttpTransport((url, init) =>
      fetch(`${base}${url}`, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string>),
          "x-dream-api-token": TOKEN,
          "x-dream-client-id": "dream",
        },
      }),
    ),
  );
  const catalog = await api.catalog({ kinds: SHOWN_PROJECT_KINDS });
  const state = decodePersistedState(
    mergeWorkspaceAndCatalog({
      catalog,
      workspace: {
        settings: DEFAULT_SETTINGS,
        workspaceProjects: [
          { projectId: ordinary.id, sortOrder: 0, status: "open" },
        ],
      },
    }),
  );
  expect(
    [...state.projects, ...state.closedProjects].map((p) => p.id),
  ).not.toContain(notes.id);
  const renamed = state.projects.map((project) =>
    project.id === ordinary.id ? { ...project, name: "Renamed" } : project,
  );
  const sync = createCatalogSync({ api });
  sync.reset({ chats: [], closedProjects: [], projects: [] });
  const live = { ...state, projects: renamed };
  const encoded = encodePersistedState(live);
  await sync.push(
    live as never,
    {
      chats: encoded.chats,
      closedProjects: encoded.closedProjects,
      projects: encoded.projects,
    } as never,
  );

  expect(await storedProject(notes.id)).toEqual(notesBefore);
  const stored = await storedProject(ordinary.id);
  expect(stored?.name).toBe("Renamed");
  expect(stored?.app).toEqual(ordinary.app);
});

test("removing a Project of another kind removes its Managed folder and nothing else", async () => {
  const { path: folder } = await post("/api/project-folders", {
    files: { "README.md": "# Notes\n", "notes/first.md": "first" },
    kind: "example.notes",
    name: "Meeting notes",
    projectId: "notes-project-4",
  });
  expect(path.dirname(folder)).toBe(getKindFolderRoot("example.notes", home));
  expect(readdirSync(folder).sort()).toEqual(["README.md", "notes"]);

  // A folder under the same root without this host's tag is never removed.
  const stranger = path.join(
    getKindFolderRoot("example.notes", home),
    "other-notes-proj0005-00000000",
  );
  const { mkdirSync } = await import("node:fs");
  mkdirSync(stranger);
  writeFileSync(path.join(stranger, "keep.md"), "keep");

  const notes = {
    ...rawProject("notes-project-4", folder),
    standalone: {
      createdAt: "2026-12-05T00:00:00.000Z",
      kind: "example.notes",
    },
  };
  const strangerProject = {
    ...rawProject("notes-project-5", stranger),
    standalone: {
      createdAt: "2026-12-05T00:00:00.000Z",
      kind: "example.notes",
    },
  };
  await post("/api/catalog/changes", { projects: [notes, strangerProject] });
  await post("/api/catalog/changes", {
    removedProjectIds: [notes.id, strangerProject.id],
  });

  await until(() => !existsSync(folder));
  await settle();
  expect(existsSync(path.join(stranger, "keep.md"))).toBe(true);
  expect(existsSync(getKindFolderRoot("example.notes", home))).toBe(true);
});
