import type { HostSettingsResponse } from "@dream/protocol/types/host-settings.js";
import { describe, expect, test, vi } from "vitest";
import { createStore } from "zustand/vanilla";
import { CLIENT_ID } from "@/lib/client-id";
import { DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { AppSettings, McpServerConfig } from "@/types/ide";
import {
  HOST_SETTINGS_CAPABILITY,
  loadHostMcpServers,
  mutateHostMcpServers,
  startHostSettingsSync,
} from "./host-settings-sync";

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
      loadHostMcpServers({ api, hasCapability: () => false }),
    ).rejects.toThrow(/does not support Host settings/i);

    const loaded = await loadHostMcpServers({
      api,
      hasCapability: () => true,
    });
    expect(loaded.servers).toEqual(initial);

    // Concurrent modification by another client produces a conflict without writing.
    stored = remoteChanged;
    const conflict = await mutateHostMcpServers(loaded, (servers) => servers, {
      api,
      hasCapability: () => true,
    });
    expect(conflict).toEqual({ servers: remoteChanged, status: "conflict" });
    expect(updateHostSettings).not.toHaveBeenCalled();

    // Matching baseline writes with CLIENT_ID origin.
    const updated = await mutateHostMcpServers(
      conflict,
      (servers) => servers.map((s) => ({ ...s, enabled: true })),
      { api, hasCapability: () => true },
    );
    expect(updated.status).toBe("updated");
    expect(updated.servers[0].enabled).toBe(true);
    expect(updateHostSettings.mock.calls[0][0].origin).toBe(CLIENT_ID);
  });

  test("startHostSettingsSync exposes ready and refresh handles for handoff sync", async () => {
    let mode: AppSettings["defaultPermissionMode"] =
      DEFAULT_SETTINGS.defaultPermissionMode;
    const api = {
      hostSettings: vi.fn(async () =>
        makeResponse({ settings: { defaultPermissionMode: mode } }),
      ),
      importHostSettings: vi.fn(async () => ({ imported: false })),
      updateHostSettings: vi.fn(async () => makeResponse()),
    };
    const store = createStore<{
      settings: AppSettings;
      setSettings: (updater: (prev: AppSettings) => AppSettings) => void;
    }>((set) => ({
      settings: DEFAULT_SETTINGS,
      setSettings: (updater) =>
        set((state) => ({ settings: updater(state.settings) })),
    }));
    const events = {
      onEvent: () => () => {},
      onReset: () => () => {},
    };

    let handle:
      | { ready: Promise<void>; refresh: () => Promise<void> }
      | undefined;
    const stop = startHostSettingsSync(
      store,
      { capabilities: [HOST_SETTINGS_CAPABILITY] },
      {
        api,
        events,
        offerOwn: false,
        onHandle: (next) => {
          handle = next;
        },
      },
    );

    expect(handle).toBeDefined();
    await handle?.ready;
    expect(store.getState().settings.defaultPermissionMode).toBe(
      DEFAULT_SETTINGS.defaultPermissionMode,
    );

    mode = "full-access";
    await handle?.refresh();
    expect(store.getState().settings.defaultPermissionMode).toBe("full-access");
    stop();
  });
});
