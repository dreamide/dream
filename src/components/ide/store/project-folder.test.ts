import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import { expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createFakeApiClient } from "@/lib/api-client-fake";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { createCatalogActions } from "./catalog-actions";
import { createCatalogSync } from "./catalog-sync";
import type { IdeState } from "./ide-store-types";
import { createProjectFolderChange } from "./project-folder";
import { createProjectLifecycleActions } from "./project-lifecycle-actions";

const accepted = (id: string) => ({
  projectIds: [id],
  conflicts: [],
  chatIds: [],
  removedProjectIds: [],
  removedChatIds: [],
});

const setup = () => {
  const project = {
    ...createProjectConfig("/old", DEFAULT_SETTINGS),
    hostId: "dev",
  };
  const chat = createChatConfig(project, { title: "Kept" });
  const store = createStore<IdeState>(
    () =>
      ({
        projects: [project],
        closedProjects: [],
        chats: [chat],
        settings: DEFAULT_SETTINGS,
        stateHydrated: true,
        gitWriteByProject: {},
        projectTerminalSessionIds: {},
        terminalStatus: {},
        sendingChatIds: {},
        streamingChatIds: {},
        hostRunningChatIds: {},
        awaitingAnswerChatIds: {},
        hostAwaitingApprovalChatIds: {},
      }) as unknown as IdeState,
  );
  store.setState(
    createProjectLifecycleActions(store.setState, store.getState, {
      persist: () => {},
    }),
  );
  const { client } = createFakeApiClient({
    hostDirectories: () => ({
      directories: [],
      home: "/home",
      parent: "/home",
      path: "/home/new",
      separator: "/",
      truncated: false,
    }),
    catalogChanges: () => accepted(project.id),
  });
  const hostDirectories = vi.spyOn(client, "hostDirectories");
  const write = vi.spyOn(client, "catalogChanges");
  const hasDrafts = vi.fn(() => false);
  const sync = createCatalogSync({ api: client });
  sync.reset(store.getState());
  const catalog = { sync: vi.fn(() => sync) };
  const persist = vi.fn(() => {
    void sync.push(store.getState(), store.getState());
  });
  const loadCatalog = vi.fn(async () => ({ projects: [project], chats: [] }));
  const { verifyProjectFolder: verify } = createCatalogActions(
    store.setState,
    store.getState,
    {
      persist,
      loadCatalog,
      getPlatform: () => ({
        homeLabel: "This computer",
        homeRoute: { id: "local", kind: "local" },
      }),
    },
  );
  const change = createProjectFolderChange(store.setState, store.getState, {
    persist,
    verify,
    api: client,
    catalog,
    hasDrafts,
    hosts: { reach: async () => true },
  });
  const controller = new AbortController();
  const save = () =>
    change(
      project,
      "~/new",
      (current: ProjectConfig) => ({ ...current, name: "Updated" }),
      controller.signal,
    );
  return {
    catalog,
    chat,
    controller,
    hasDrafts,
    hostDirectories,
    project,
    save,
    store,
    sync,
    loadCatalog,
    persist,
    write,
  };
};

test("a pending autosave cannot undo a successful folder change", async () => {
  const { project, save, store, sync, write } = setup();
  const renamed = { ...project, name: "Updated" };
  store.setState({ projects: [renamed] });
  let pending: ReturnType<typeof sync.push> | undefined;
  write.mockImplementationOnce(async () => {
    pending = sync.push(store.getState(), store.getState());
    return accepted(project.id);
  });
  expect(await save()).toBeNull();
  await pending;
  expect(await sync.push(store.getState(), store.getState())).toBeNull();
  expect(write).toHaveBeenCalledTimes(1);
  expect(write.mock.calls[0][0].projects).toEqual([
    { ...renamed, path: "/home/new" },
  ]);
});

test("a lost acknowledgement is checked against the host before accepting the edit", async () => {
  const { project, save, store, sync, loadCatalog, write } = setup();
  write.mockRejectedValueOnce(new Error("lost response"));
  loadCatalog.mockResolvedValueOnce({
    projects: [{ ...project, path: "/home/new", name: "Updated" }],
    chats: [],
  });
  expect(await save()).toBeNull();
  expect(loadCatalog).toHaveBeenCalledWith(
    "dev",
    undefined,
    expect.any(AbortSignal),
  );
  expect(store.getState().projects[0].path).toBe("/home/new");
  expect(await sync.push(store.getState(), store.getState())).toBeNull();
});

test("an unconfirmed folder cannot be overwritten by autosave until the host is read again", async () => {
  const { project, save, store, sync, loadCatalog, write } = setup();
  write.mockRejectedValueOnce(new Error("lost response"));
  loadCatalog.mockRejectedValueOnce(new Error("offline"));
  await expect(save()).rejects.toThrow("offline");
  store
    .getState()
    .updateProject(project.id, (current) => ({ ...current, name: "Other" }));
  expect(await sync.push(store.getState(), store.getState())).toBeNull();
  sync.remember({ projects: [project] });
  await sync.push(store.getState(), store.getState());
  expect(write).toHaveBeenCalledTimes(2);
});

test("an autosave during the write cannot restore the old path or lose newer edits", async () => {
  const { project, save, store, sync, write } = setup();
  const started = Promise.withResolvers<void>();
  const reply = Promise.withResolvers<void>();
  write.mockImplementationOnce(async () => {
    started.resolve();
    await reply.promise;
    return accepted(project.id);
  });
  const change = save();
  await started.promise;
  store.getState().updateProject(project.id, (current) => ({
    ...current,
    runCommand: "new command",
  }));
  const pending = sync.push(store.getState(), store.getState());
  reply.resolve();
  expect(await change).toBeNull();
  await pending;
  await sync.push(store.getState(), store.getState());
  const rows = write.mock.calls.flatMap(([changes]) => changes.projects ?? []);
  expect(rows.map((row) => row.path)).toEqual(["/home/new", "/home/new"]);
  expect(rows.at(-1)).toMatchObject({ runCommand: "new command" });
});

test("a project closed during the write keeps the accepted folder without reopening", async () => {
  const { project, controller, save, store, write } = setup();
  write.mockImplementationOnce(async () => {
    store.setState({ projects: [], closedProjects: [project] });
    controller.abort();
    return accepted(project.id);
  });
  expect(await save()).toBeNull();
  expect(store.getState().projects).toEqual([]);
  expect(store.getState().closedProjects[0]).toMatchObject({
    id: project.id,
    path: "/home/new",
    name: "Updated",
  });
});

test("editing a folder uses its own host and keeps its identity and chats", async () => {
  const { catalog, chat, hostDirectories, project, save, store, write } =
    setup();
  store.setState({
    closedProjects: [createProjectConfig("/home/new", DEFAULT_SETTINGS)],
  });
  expect(await save()).toBeNull();
  expect(hostDirectories).toHaveBeenCalledWith(
    { path: "~/new" },
    expect.objectContaining({ hostId: "dev" }),
  );
  expect(catalog.sync).toHaveBeenCalledWith("dev");
  const expected = { ...project, name: "Updated", path: "/home/new" };
  expect(store.getState().projects).toEqual([expected]);
  expect(store.getState().chats).toEqual([chat]);
  expect(write.mock.calls[0][0]).toEqual({
    projects: [expected],
    chats: [],
    removedProjectIds: [],
    removedChatIds: [],
  });
});

test.each([
  "abort",
  "close",
  "dirty",
])("rechecks the project after another queued write (%s)", async (action) => {
  const { catalog, controller, hasDrafts, project, save, store, sync, write } =
    setup();
  const gate = Promise.withResolvers<void>();
  write.mockImplementationOnce(async () => {
    await gate.promise;
    return accepted(project.id);
  });
  store.setState({ projects: [{ ...project, name: "Earlier" }] });
  const earlier = sync.push(store.getState(), store.getState());
  const change = save();
  await vi.waitFor(() => expect(catalog.sync).toHaveBeenCalled());
  if (action === "abort") controller.abort();
  if (action === "close")
    store.setState({ projects: [], closedProjects: [project] });
  if (action === "dirty") hasDrafts.mockReturnValue(true);
  gate.resolve();
  await earlier;
  expect(await change).toBe(
    action === "dirty" ? "folderDirty" : "folderFailed",
  );
  expect(write).toHaveBeenCalledTimes(1);
});

test.each([
  "projects",
  "closedProjects",
] as const)("a folder taken in %s cannot be reused", async (key) => {
  const { project, save, store, write } = setup();
  const other = { ...project, id: "other", path: "/home/new/" };
  store.setState({ [key]: [...store.getState()[key], other] });
  expect(await save()).toBe("folderTaken");
  expect(store.getState().projects[0]).toBe(project);
  expect(write).not.toHaveBeenCalled();
});

test("a failed lookup or cancelled request changes nothing", async () => {
  const { controller, hostDirectories, project, save, store, write } = setup();
  hostDirectories.mockRejectedValueOnce(new Error("Missing folder"));
  await expect(save()).rejects.toThrow("Missing folder");
  const pending = save();
  controller.abort();
  await pending;
  expect(store.getState().projects[0]).toBe(project);
  expect(write).not.toHaveBeenCalled();
});

test("a running turn, a terminal or unsaved files keep the project in place", async () => {
  const { chat, hasDrafts, project, save, store, write } = setup();
  store.setState({ hostRunningChatIds: { [chat.id]: project.hostId } });
  expect(await save()).toBe("folderBusy");
  store.setState({
    hostRunningChatIds: {},
    projectTerminalSessionIds: { [project.id]: ["shell"] },
  });
  expect(await save()).toBe("folderBusy");
  store.setState({ projectTerminalSessionIds: {} });
  hasDrafts.mockReturnValue(true);
  expect(await save()).toBe("folderDirty");
  expect(store.getState().projects[0]).toBe(project);
  expect(write).not.toHaveBeenCalled();
});
