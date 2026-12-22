// Writing settings settles the models in use (settleModelSelection): an open
// project or chat whose model the new settings no longer offer moves, at the
// write itself rather than in an effect afterwards.
import { expect, test } from "vitest";
import { createStore } from "zustand/vanilla";
import type { ApiResponseOf } from "@/lib/api-client";
import {
  createFakeApiClient,
  type FakeApiHandlers,
} from "@/lib/api-client-fake";
import {
  createChatConfig,
  createProjectConfig,
  DEFAULT_SETTINGS,
  withSelectedModels,
} from "@/lib/ide-defaults";
import { chatOptionsForHost } from "../chat/chat-model-selection";
import { createCatalogActions } from "./catalog-actions";
import { providersForHost } from "./host-preferences";
import type { IdeState } from "./ide-store-types";
import {
  DEFAULT_PROVIDER_MODELS,
  toggleProviderModelInSettings,
} from "./provider-model-state";
import { createSettingsActions } from "./settings-actions";

const createTestStore = (handlers: FakeApiHandlers = {}) => {
  const settings = withSelectedModels(
    withSelectedModels(DEFAULT_SETTINGS, "openai", ["gpt-a", "gpt-b"]),
    "anthropic",
    ["opus"],
  );
  const project = {
    ...createProjectConfig("/work/app", settings),
    model: "gpt-b",
    provider: "openai" as const,
  };
  const chat = {
    ...createChatConfig(project, { title: "Chat" }),
    model: "gpt-b",
    provider: "openai" as const,
  };
  const store = createStore<IdeState>(
    () =>
      ({
        chats: [chat],
        closedProjects: [],
        projects: [project],
        cliLatestVersions: {},
        cliUpgrades: {},
        providerModels: DEFAULT_PROVIDER_MODELS,
        remoteProviders: {},
        hosts: {},
        settings,
      }) as unknown as IdeState,
  );
  const { client, calls } = createFakeApiClient(handlers);
  const catalogs = createCatalogActions(store.setState, store.getState, {
    persist: () => {},
  });
  catalogs.lifecycle.resume("local");
  catalogs.lifecycle.resume("box");
  store.setState(
    createSettingsActions(store.setState, store.getState, {
      api: client,
      connectionSignal: catalogs.connectionSignal,
    }),
  );
  return { chat, project, store, catalogs: catalogs.lifecycle, calls };
};

test("unpicking a model moves the projects and chats on it", () => {
  const { store } = createTestStore();

  store
    .getState()
    .setSettings((prev) =>
      toggleProviderModelInSettings(prev, "openai", "gpt-b", false),
    );

  const state = store.getState();
  expect(state.settings.openAiSelectedModels).toEqual(["gpt-a"]);
  expect(state.projects[0].model).toBe("gpt-a");
  expect(state.chats[0].model).toBe("gpt-a");
});

test("disabling a provider moves its projects and chats to the default", () => {
  const { store } = createTestStore();

  store.getState().setSettings((settings) => ({
    ...settings,
    disabledProviders: ["openai"],
  }));

  const state = store.getState();
  expect([state.projects[0].provider, state.projects[0].model]).toEqual([
    "anthropic",
    "opus",
  ]);
  expect([state.chats[0].provider, state.chats[0].model]).toEqual([
    "anthropic",
    "opus",
  ]);
});

test("a settings change that offers the same models moves nothing", () => {
  const { chat, project, store } = createTestStore();

  store.getState().setSettings((settings) => ({
    ...settings,
    expandToolCalls: !settings.expandToolCalls,
  }));

  expect(store.getState().projects[0]).toBe(project);
  expect(store.getState().chats[0]).toBe(chat);
});

test("an older model fetch finishing last keeps the newer CLI version", async () => {
  const listing = (version: string) => ({
    installed: true,
    models: [],
    source: "cli" as const,
    version: `codex-cli ${version}`,
  });
  let finishAll: () => void = () => {};
  const { store } = createTestStore({
    cliUpdates: () => ({ checkedAt: "2026-10-26T21:06:30.000Z", latest: {} }),
    providerModels: (request) =>
      request?.provider === "openai"
        ? { fetchedAt: "2026-10-26T21:06:30.000Z", openai: listing("0.164.0") }
        : new Promise((resolve) => {
            finishAll = () =>
              resolve({
                fetchedAt: "2026-10-26T21:06:38.000Z",
                openai: listing("0.163.0"),
              });
          }),
  });

  // Opening settings starts an all-provider fetch; the upgrade's forced
  // re-read of Codex starts and finishes while it is still running.
  const all = store.getState().refreshProviderModels();
  await store
    .getState()
    .refreshProviderModels({ force: true, provider: "openai" });
  finishAll();
  await all;

  expect(store.getState().providerModels.openai.version).toBe(
    "codex-cli 0.164.0",
  );
});

const listing = (
  version: string,
  id = "gpt-b",
): ApiResponseOf<"providerModels"> => ({
  fetchedAt: new Date().toISOString(),
  openai: {
    installed: true,
    models: [{ id, label: id }],
    source: "cli",
    version,
  },
});

test.each([
  "local",
  "box",
])("only the current %s connection can publish listings to Chat", async (hostId) => {
  const first = Promise.withResolvers<ApiResponseOf<"providerModels">>();
  const second = Promise.withResolvers<ApiResponseOf<"providerModels">>();
  const pending = [first, second];
  let next = 0;
  const { store, catalogs, calls } = createTestStore({
    providerModels: () => pending[next++].promise,
    cliUpdates: () => ({ checkedAt: "now", latest: {} }),
  });
  const refresh = () =>
    store.getState().refreshProviderModels({ hostId, provider: "openai" });
  const count = () =>
    calls.filter((call) => call.name === "providerModels").length;
  const old = refresh();
  const joined = refresh();
  expect(count()).toBe(1);
  catalogs.suspend(hostId);
  await refresh();
  expect(count()).toBe(1);
  catalogs.resume(hostId);
  const fresh = refresh();
  expect(count()).toBe(2);
  second.resolve(listing("new"));
  await fresh;
  first.resolve(listing("old", "gpt-a"));
  await Promise.all([old, joined]);
  await refresh();
  expect(count()).toBe(2);
  expect(
    providersForHost(store.getState(), hostId).providerModels.openai.version,
  ).toBe("new");
  const option = chatOptionsForHost(store.getState(), hostId).find(
    (model) => model.id === "gpt-b",
  );
  expect(option?.installed).toBe(true);
  expect(option?.unavailable).not.toBe(true);
  expect(calls.filter((call) => call.name === "cliUpdates")).toHaveLength(1);
});

test("retired failures cannot delete a replacement read or recreate a forgotten listing", async () => {
  const old = Promise.withResolvers<ApiResponseOf<"providerModels">>();
  const fresh = Promise.withResolvers<ApiResponseOf<"providerModels">>();
  const pending = [old, fresh];
  let next = 0;
  const { store, catalogs, calls } = createTestStore({
    providerModels: () => pending[next++].promise,
  });
  const refresh = () =>
    store.getState().refreshProviderModels({ hostId: "box" });
  const retired = refresh();
  catalogs.suspend("box");
  catalogs.resume("box");
  const current = refresh();
  old.reject(new Error("Old error"));
  await retired;
  const joined = refresh();
  expect(calls).toHaveLength(2);
  expect(
    store.getState().remoteProviders.box.providerModels.openai.error,
  ).toBeNull();
  catalogs.forget("box");
  fresh.resolve(listing("forgotten"));
  await Promise.all([current, joined]);
  await refresh();
  expect(calls).toHaveLength(2);
  expect(store.getState().remoteProviders.box).toBeUndefined();
});

test("one fresh home Provider does not suppress a full listing", async () => {
  const { store, calls } = createTestStore({
    providerModels: () => listing("current"),
  });
  await store.getState().refreshProviderModels({ provider: "openai" });
  await store.getState().refreshProviderModels();
  expect(calls.filter((call) => call.name === "providerModels")).toHaveLength(
    2,
  );
});

test("an explicit retry across replacement shares the upgrade and checks the current installation", async () => {
  const upgrade = Promise.withResolvers<ApiResponseOf<"cliUpgrade">>();
  const { store, catalogs, calls } = createTestStore({
    cliUpgrade: () => upgrade.promise,
    providerModels: () => listing("codex-cli 1.2.3"),
  });
  const run = () => store.getState().upgradeCli("openai", "box");
  const old = run();
  catalogs.suspend("box");
  catalogs.resume("box");
  const retried = run();
  upgrade.resolve({ ok: true, output: "done" });
  expect(await old).toEqual({ status: "failed", error: "Host disconnected." });
  expect(await retried).toMatchObject({ status: "updated", version: "1.2.3" });
  expect(calls.filter((call) => call.name === "cliUpgrade")).toHaveLength(1);
  expect(calls.filter((call) => call.name === "providerModels")).toHaveLength(
    1,
  );
});

test("late update checks and upgrades cannot refresh a replacement connection", async () => {
  const update = Promise.withResolvers<ApiResponseOf<"cliUpdates">>();
  const upgrade = Promise.withResolvers<ApiResponseOf<"cliUpgrade">>();
  const { store, catalogs, calls } = createTestStore({
    providerModels: () => listing("first"),
    cliUpdates: () => update.promise,
    cliUpgrade: () => upgrade.promise,
  });
  const options = { hostId: "box", provider: "openai" as const };
  await store.getState().refreshProviderModels(options);
  const check = store.getState().checkCliUpdates(options);
  const upgrading = store.getState().upgradeCli("openai", "box");
  catalogs.suspend("box");
  catalogs.resume("box");
  update.resolve({ checkedAt: "now", latest: { openai: "old" } });
  upgrade.resolve({ ok: true, output: "done" });
  await Promise.all([check, upgrading]);
  expect(calls.map((call) => call.name)).toEqual([
    "providerModels",
    "cliUpdates",
    "cliUpgrade",
  ]);
  expect(store.getState().remoteProviders.box).toBeUndefined();
});
