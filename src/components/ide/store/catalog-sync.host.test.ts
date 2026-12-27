// The window's catalog sync against a real host: a project opened on an SSH
// host, saved the way the store saves it, is in the host's catalog
// afterwards (and so survives a reload of the window).
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { encodePersistedState } from "@dream/desktop-shared/persisted-state-codec.js";
import { createHost } from "@dream/host";
import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import { afterAll, beforeAll, expect, test } from "vitest";
import { createApiClient, createHttpTransport } from "@/lib/api-client";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { createCatalogSync } from "./catalog-sync";

const TOKEN = "test-token";
let host: Awaited<ReturnType<typeof createHost>> | null = null;
let base = "";

beforeAll(async () => {
  host = createHost({
    dataDirectory: mkdtempSync(path.join(os.tmpdir(), "dream-sync-host-")),
  });
  const port = await host.listen({ apiToken: TOKEN, port: 0 });
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await host?.close();
});

const client = () =>
  createApiClient(
    createHttpTransport((url, init) =>
      fetch(`${base}${url}`, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string>),
          "x-dream-api-token": TOKEN,
        },
      }),
    ),
  );

test("a folder edit keeps the original chat and never adopts a conflicting project", async () => {
  const api = client();
  const sync = createCatalogSync({
    api,
    onConflicts: () => {
      throw new Error("A folder edit must not adopt the conflicting project.");
    },
  });
  const project = createProjectConfig("/original", DEFAULT_SETTINGS);
  const other = createProjectConfig("/taken", DEFAULT_SETTINGS);
  const chat = createChatConfig(project, { title: "Keep this chat" });
  await api.catalogChanges({
    projects: [project, other],
    chats: [chat],
    removedProjectIds: [],
    removedChatIds: [],
  });
  const save = (next: ProjectConfig) =>
    sync.saveProjectFolder(next.id, {
      prepare: () => next,
      commit: () => {},
      recover: async () => false,
      persist: () => {},
    });
  expect(await save({ ...project, path: other.path })).toBe("folderTaken");
  expect((await api.catalog({})).projects).toContainEqual(
    expect.objectContaining({ id: project.id, path: project.path }),
  );
  const next = { ...project, path: "/changed" };
  expect(await save(next)).toBeNull();
  const catalog = await api.catalog({});
  expect(catalog.projects).toContainEqual(
    expect.objectContaining({ id: project.id, path: next.path }),
  );
  expect(catalog.chats).toContainEqual(
    expect.objectContaining({ id: chat.id, projectId: project.id }),
  );
});

test("a project opened on a host reaches that host's catalog", async () => {
  const api = client();
  const sync = createCatalogSync({ api });
  sync.reset({ chats: [], closedProjects: [], projects: [] });

  const project: ProjectConfig = {
    ...createProjectConfig("/root/devops", DEFAULT_SETTINGS),
    hostId: "dev",
  };
  const draft = createChatConfig(project, { title: "New chat" });
  const live = {
    chats: [draft],
    closedProjects: [],
    projects: [{ ...project, ui: { ...project.ui, activeChatId: draft.id } }],
  };
  const encoded = encodePersistedState({
    ...live,
    messagesByChatId: {},
    settings: DEFAULT_SETTINGS,
  } as never);

  const result = await sync.push(
    live as never,
    {
      chats: encoded.chats,
      closedProjects: encoded.closedProjects,
      projects: encoded.projects,
    } as never,
  );
  expect(result).not.toBeNull();
  expect(result?.conflicts).toEqual([]);

  const catalog = await api.catalog({});
  expect(catalog.projects.map((item) => (item as { id: string }).id)).toContain(
    project.id,
  );
});
