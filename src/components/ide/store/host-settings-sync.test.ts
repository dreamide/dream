import type { HostSettingsResponse } from "@dream/protocol/types/host-settings.js";
import { describe, expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { CLIENT_ID } from "@/lib/client-id";
import { DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { McpServerConfig } from "@/types/ide";
import {
  createHostSettingsActions,
  HOST_SETTINGS_CAPABILITY,
  hostKeepsSettings,
  hostSettingsStatus,
  loadHostMcpServers,
  mutateHostMcpServers,
} from "./host-settings-sync";
import type { IdeState } from "./ide-store-types";

const makeServer = (
  overrides: Partial<McpServerConfig> = {},
): McpServerConfig => ({
  args: [],
  command: "npx",
  createdAt: "2026-01-01T00:00:00.000Z",
  enabled: true,
  env: {},
  headers: {},
  id: "s1",
  name: "fs",
  transport: "stdio",
  url: "",
  ...overrides,
});

const makeResponse = (
  overrides: Partial<HostSettingsResponse> = {},
): HostSettingsResponse => ({
  initialized: true,
  mcpServers: [],
  settings: { defaultPermissionMode: "full-access" },
  ...overrides,
});

const asHostServers = (
  servers: McpServerConfig[],
): HostSettingsResponse["mcpServers"] =>
  servers.map((server) => ({
    ...server,
    envKeys: [],
    headerKeys: [],
    secretsMissing: false,
  }));

describe("client-side Host settings", () => {
  test("hostKeepsSettings honors capability for remote hosts", () => {
    const hasCap = (hostId: string, cap: string) =>
      hostId === "remote-1" && cap === HOST_SETTINGS_CAPABILITY;
    expect(hostKeepsSettings("remote-1", hasCap)).toBe(true);
    expect(hostKeepsSettings("remote-2", hasCap)).toBe(false);
  });

  test("refreshRemoteSettings fails closed with defaultPermissionMode ask on initial error", async () => {
    const store = createStore<IdeState>(
      () =>
        ({
          hosts: { box: { error: null, loaded: true, state: "connected" } },
          remoteSettings: {},
          settings: DEFAULT_SETTINGS,
        }) as unknown as IdeState,
    );
    const api = {
      hostSettings: vi.fn(async () => {
        throw new Error("network down");
      }),
      updateHostSettings: vi.fn(),
    };
    const { signal } = new AbortController();
    const actions = createHostSettingsActions(store.setState, store.getState, {
      api,
      hasCapability: () => true,
      connectionSignal: () => signal,
    });

    await actions.refreshRemoteSettings("box");

    expect(store.getState().remoteSettings.box).toMatchObject({
      canInherit: false,
      overrides: { defaultPermissionMode: "ask" },
    });
    expect(
      hostSettingsStatus(store.getState(), "box", () => true).error,
    ).toContain("network down");
  });

  test("reconnect retains confirmed defaults and does not wait for a retired save", async () => {
    const store = createStore<IdeState>(
      () =>
        ({
          hosts: { box: { loaded: true, state: "connected" } },
          remoteSettings: {
            box: {
              overrides: { defaultPermissionMode: "ask" },
              canInherit: true,
            },
          },
          settings: DEFAULT_SETTINGS,
        }) as unknown as IdeState,
    );
    let controller = new AbortController();
    const late = Promise.withResolvers<HostSettingsResponse>();
    const save = vi.fn(() => late.promise);
    const read = vi.fn(async () =>
      makeResponse({ settings: { defaultModel: "fresh" } }),
    );
    const actions = createHostSettingsActions(store.setState, store.getState, {
      api: { hostSettings: read, updateHostSettings: save },
      hasCapability: () => true,
      connectionSignal: () => controller.signal,
    });
    const writing = actions.changeRemoteSettings("box", "inherit");
    await actions.changeRemoteSettings("box", "inherit");
    expect(save).toHaveBeenCalledTimes(1);
    const waiting = actions.refreshRemoteSettings("box");
    controller.abort();
    expect(store.getState().remoteSettings.box).toMatchObject({
      saving: false,
      overrides: { defaultPermissionMode: "ask" },
    });
    controller = new AbortController();
    await actions.refreshRemoteSettings("box");
    await Promise.all([writing, waiting]);
    late.reject(new Error("retired"));
    await Promise.resolve();
    expect(store.getState().remoteSettings.box.overrides.defaultModel).toBe(
      "fresh",
    );
    expect(save).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  test("changeRemoteSettings seeds legacy hosts on first write and supports inherit on capable hosts", async () => {
    const store = createStore<IdeState>(
      () =>
        ({
          hosts: {
            legacy: { error: null, loaded: true, state: "connected" },
            modern: { error: null, loaded: true, state: "connected" },
          },
          remoteSettings: {
            legacy: { canInherit: false, overrides: {} },
            modern: {
              canInherit: true,
              overrides: { defaultPermissionMode: "ask" },
            },
          },
          setSettings: (
            updater: (s: IdeState["settings"]) => IdeState["settings"],
          ) => store.setState({ settings: updater(store.getState().settings) }),
          settings: DEFAULT_SETTINGS,
        }) as unknown as IdeState,
    );
    const updateHostSettings = vi.fn(async (body) =>
      makeResponse({
        settingKeys: body.inherit ? [] : ["defaultPermissionMode"],
        settings: body.inherit ? {} : { defaultPermissionMode: "ask" },
      }),
    );
    const { signal } = new AbortController();
    const actions = createHostSettingsActions(store.setState, store.getState, {
      api: {
        hostSettings: vi.fn(async () => makeResponse()),
        updateHostSettings,
      },
      hasCapability: () => true,
      connectionSignal: () => signal,
    });

    // Legacy first write sends full picked settings so unmentioned keys don't revert.
    await actions.updateHostSettings("legacy", (prev) => ({
      ...prev,
      defaultPermissionMode: "ask",
    }));
    expect(updateHostSettings).toHaveBeenCalledTimes(1);
    const legacyPayload = updateHostSettings.mock.calls[0][0];
    expect(legacyPayload.origin).toBe(CLIENT_ID);
    expect(legacyPayload.settings).toMatchObject({
      changeCheckpoints: DEFAULT_SETTINGS.changeCheckpoints,
      defaultPermissionMode: "ask",
    });

    // Modern host supports inheriting back to home defaults.
    await actions.updateHostSettings("modern", "inherit");
    expect(updateHostSettings.mock.calls[1][0]).toEqual({
      inherit: ["defaultPermissionMode"],
      origin: CLIENT_ID,
    });
    expect(store.getState().remoteSettings.modern).toEqual({
      canInherit: true,
      overrides: {},
    });

    // Local update routes straight to setSettings.
    await actions.updateHostSettings("local", (prev) => ({
      ...prev,
      defaultPermissionMode: "ask",
    }));
    expect(store.getState().settings.defaultPermissionMode).toBe("ask");
  });

  test("loadHostMcpServers and mutateHostMcpServers enforce capability, origin, and CAS conflicts", async () => {
    const initial = [makeServer()];
    const remoteChanged = [makeServer({ enabled: false })];
    let stored = initial;
    const updateHostSettings = vi.fn(async ({ mcpServers }) => {
      stored = mcpServers;
      return makeResponse({ mcpServers: asHostServers(mcpServers) });
    });
    const api = {
      hostSettings: vi.fn(async () =>
        makeResponse({ mcpServers: asHostServers(stored) }),
      ),
      updateHostSettings,
    };

    // Unsupported remote host is rejected before calling the route.
    await expect(
      loadHostMcpServers("old-host", { api, hasCapability: () => false }),
    ).rejects.toThrow(/does not support Host settings/i);

    const loaded = await loadHostMcpServers("box", {
      api,
      hasCapability: () => true,
    });
    expect(loaded.servers).toEqual(initial);

    // Concurrent modification by another client produces a conflict without writing.
    stored = remoteChanged;
    const conflict = await mutateHostMcpServers(
      "box",
      loaded,
      (servers) => servers,
      { api, hasCapability: () => true },
    );
    expect(conflict).toEqual({ servers: remoteChanged, status: "conflict" });
    expect(updateHostSettings).not.toHaveBeenCalled();

    // Matching baseline writes with CLIENT_ID origin.
    const updated = await mutateHostMcpServers(
      "box",
      conflict,
      (servers) => servers.map((s) => ({ ...s, enabled: true })),
      { api, hasCapability: () => true },
    );
    expect(updated.status).toBe("updated");
    expect(updated.servers[0].enabled).toBe(true);
    expect(updateHostSettings.mock.calls[0][0].origin).toBe(CLIENT_ID);
  });
});
