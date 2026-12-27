import { createChatConfig } from "@dream/protocol/catalog-entries.js";
import { expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { createFakeApiClient } from "@/lib/api-client-fake";
import { createProjectConfig, DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { createCatalogSync } from "./catalog-sync";
import type { IdeState } from "./ide-store-types";
import { createProjectFolderChange } from "./project-folder";
import { createProjectLifecycleActions } from "./project-lifecycle-actions";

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
    catalogChanges: () => ({
      chatIds: [],
      conflicts: [],
      projectIds: [project.id],
      removedChatIds: [],
      removedProjectIds: [],
    }),
  });
  const hostDirectories = vi.spyOn(client, "hostDirectories");
  const write = vi.spyOn(client, "catalogChanges");
  const hasDrafts = vi.fn(() => false);
  const sync = createCatalogSync({ api: client });
  sync.reset(store.getState());
  const catalog = { sync: vi.fn(() => sync) };
  const change = createProjectFolderChange(store.getState, {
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
    write,
  };
};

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
  expect(write).toHaveBeenCalledWith({
    projects: [expected],
    chats: [],
    removedProjectIds: [],
    removedChatIds: [],
  });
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
