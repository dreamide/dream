// Two clients on one real home host keep their Settings as the host's: the
// desktop offers its own once, both then show the host's, and a change one
// makes reaches the other through the host's `hostSettings` event.
import { mkdtempSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHost } from "@dream/host";
import { HOST_CAPABILITIES } from "@dream/protocol/host-protocol.js";
import type { HostSettingsResponse } from "@dream/protocol/types/host-settings.js";
import { afterAll, beforeAll, expect, test } from "vitest";
import { create } from "zustand";
import { createApiClient, createHttpTransport } from "@/lib/api-client";
import type { CatalogEvent, CatalogEventsClient } from "@/lib/catalog-events";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import { DEFAULT_SETTINGS } from "@/lib/ide-defaults";
import type { AppSettings, McpServerConfig } from "@/types/ide";
import {
  hostKeepsSettings,
  loadHostMcpServers,
  mutateHostMcpServers,
  startHostSettingsSync,
} from "./host-settings-sync";

const TOKEN = "test-token";
let host: Awaited<ReturnType<typeof createHost>> | null = null;
let base = "";

beforeAll(async () => {
  host = createHost({
    dataDirectory: mkdtempSync(path.join(os.tmpdir(), "dream-host-settings-")),
  });
  const port = await host.listen({ apiToken: TOKEN, port: 0 });
  base = `http://127.0.0.1:${port}`;
});

afterAll(async () => {
  await host?.close();
});

const apiFor = (clientId: string) =>
  createApiClient(
    createHttpTransport((url, init) =>
      fetch(`${base}${url}`, {
        ...init,
        headers: {
          ...(init?.headers as Record<string, string>),
          "x-dream-api-token": TOKEN,
          "x-dream-client-id": clientId,
        },
      }),
    ),
  );

const docs: McpServerConfig = {
  args: [],
  command: "docs-mcp",
  createdAt: "2026-12-01T00:00:00.000Z",
  enabled: true,
  env: { DOCS_TOKEN: "secret" },
  headers: {},
  id: "docs",
  name: "docs",
  transport: "stdio",
  url: "",
};

/** A client: its own Settings, and the events the host sends it. */
const client = (settings: Partial<AppSettings>) => {
  const store = create<{
    settings: AppSettings;
    setSettings: (updater: (prev: AppSettings) => AppSettings) => void;
  }>((set) => ({
    setSettings: (updater) =>
      set((state) => ({ settings: updater(state.settings) })),
    settings: { ...DEFAULT_SETTINGS, ...settings },
  }));
  const listeners = new Set<(event: CatalogEvent) => void>();
  const events: Pick<CatalogEventsClient, "onEvent" | "onReset"> = {
    onEvent: (listener) => {
      const each = (event: CatalogEvent) =>
        listener(event, { epoch: "test", seq: 0 } as never);
      listeners.add(each);
      return () => {
        listeners.delete(each);
      };
    },
    onReset: () => () => {},
  };
  return {
    deliver: (event: CatalogEvent) => {
      for (const listener of listeners) listener(event);
    },
    events,
    store,
  };
};

const until = async (check: () => boolean) => {
  for (let attempt = 0; attempt < 200 && !check(); attempt++)
    await new Promise((resolve) => setTimeout(resolve, 10));
  expect(check()).toBe(true);
};

test("two clients on one host share its enabled models and MCP servers", async () => {
  const capabilities = HOST_CAPABILITIES;
  // The desktop offers its own settings; the host has none, so takes them.
  const desktop = client({
    defaultModel: "gpt-5.5",
    mcpServers: [docs],
    openAiSelectedModels: ["gpt-5.5"],
  });
  const stopDesktop = startHostSettingsSync(
    desktop.store,
    { capabilities },
    {
      api: apiFor("desktop"),
      delayMs: 0,
      events: desktop.events,
      offerOwn: true,
    },
  );

  const api = apiFor("check");
  const hostHas = async (check: (read: HostSettingsResponse) => boolean) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      if (check(await api.hostSettings({}))) return;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("The host never had it.");
  };
  await hostHas((read) => read.mcpServers.length === 1);

  // Another desktop with other settings offers them too, and is refused:
  // it shows the host's instead.
  const other = client({
    defaultModel: "sonnet",
    anthropicSelectedModels: ["sonnet"],
    openAiSelectedModels: [],
  });
  const stopOther = startHostSettingsSync(
    other.store,
    { capabilities },
    { api: apiFor("other"), delayMs: 0, events: other.events, offerOwn: true },
  );
  await until(() => other.store.getState().settings.defaultModel === "gpt-5.5");
  expect(other.store.getState().settings.openAiSelectedModels).toEqual([
    "gpt-5.5",
  ]);
  expect(other.store.getState().settings.mcpServers).toEqual([docs]);

  // A change on one is written to the host, and the other reads it again
  // when the host announces it.
  desktop.store.getState().setSettings((settings) => ({
    ...settings,
    openAiSelectedModels: ["gpt-5.5", "gpt-5.4"],
  }));
  await hostHas(
    (read) =>
      (read.settings.openAiSelectedModels as string[] | undefined)?.length ===
      2,
  );
  other.deliver({ kind: "hostSettings", origin: "desktop" });
  await until(
    () => other.store.getState().settings.openAiSelectedModels.length === 2,
  );

  stopDesktop();
  stopOther();
});

test("two editors of the same MCP list cannot overwrite each other's secrets", async () => {
  const api = apiFor("first");
  const other = apiFor("second");
  await api.updateHostSettings({ mcpServers: [] });
  const base = await loadHostMcpServers(LOCAL_HOST_ID, { api });
  expect(base.revision).toBeTruthy();
  await other.updateHostSettings({
    settings: { defaultPermissionMode: "ask" },
  });
  const edits = ["alpha", "beta"].map((name) => ({
    ...docs,
    name,
    env: { DOCS_TOKEN: name },
  }));
  const results = await Promise.all(
    edits.map((edit, i) =>
      mutateHostMcpServers(LOCAL_HOST_ID, base, () => [edit], {
        api: i ? other : api,
      }),
    ),
  );
  expect(results.map((r) => r.status).sort()).toEqual(["conflict", "updated"]);
  const winner = edits[results.findIndex((r) => r.status === "updated")];
  const current = await loadHostMcpServers(LOCAL_HOST_ID, { api });
  expect(current.servers).toEqual([winner]);
  expect(current.revision).not.toBe(base.revision);
  for (const result of results) expect(result).toMatchObject(current);
  await other.updateHostSettings({ mcpServers: [] });
  await expect(
    api.updateHostSettings({
      expectedMcpRevision: current.revision,
      mcpServers: [docs],
    }),
  ).rejects.toMatchObject({ status: 409 });
});

test("a host that has no settings yet is not followed", async () => {
  const desktop = client({ defaultModel: "gpt-5.5" });
  let reads = 0;
  const stop = startHostSettingsSync(
    desktop.store,
    { capabilities: HOST_CAPABILITIES },
    {
      api: {
        hostSettings: async () => {
          reads += 1;
          return {
            initialized: false,
            mcpServers: [],
            settings: { defaultModel: "" },
          };
        },
        // The offer is refused (an invalid server, say).
        importHostSettings: async () => {
          throw new Error("refused");
        },
        updateHostSettings: () => {
          throw new Error("not called");
        },
      },
      events: desktop.events,
      offerOwn: true,
    },
  );
  await until(() => reads === 1);
  expect(desktop.store.getState().settings.defaultModel).toBe("gpt-5.5");
  expect(hostKeepsSettings(LOCAL_HOST_ID)).toBe(false);
  stop();
});

test("a host that does not keep settings is left alone", () => {
  const desktop = client({ defaultModel: "gpt-5.5" });
  const stop = startHostSettingsSync(
    desktop.store,
    { capabilities: ["host-socket"] },
    {
      api: {
        hostSettings: () => {
          throw new Error("not called");
        },
        importHostSettings: () => {
          throw new Error("not called");
        },
        updateHostSettings: () => {
          throw new Error("not called");
        },
      },
      events: desktop.events,
      offerOwn: true,
    },
  );
  desktop.store.getState().setSettings((settings) => ({
    ...settings,
    defaultModel: "other",
  }));
  stop();
});

/** A host in memory that records what it is sent. */
const memoryHost = (initialized: boolean) => {
  const writes: Record<string, unknown>[] = [];
  let state = {
    initialized,
    mcpServers: [] as HostSettingsResponse["mcpServers"],
    settings: {} as Record<string, unknown>,
  };
  return {
    api: {
      hostSettings: async () => state,
      importHostSettings: async () => ({ imported: false }),
      updateHostSettings: async (change: Record<string, unknown>) => {
        writes.push(change);
        state = {
          ...state,
          initialized: true,
          settings: {
            ...state.settings,
            ...(change.settings as Record<string, unknown>),
          },
        };
        return state;
      },
    },
    writes,
  };
};

test("a late home refresh reconciles other edits without undoing a completed save", async () => {
  const host = memoryHost(true);
  const desktop = client({ defaultModel: "old" });
  await host.api.updateHostSettings({ settings: { defaultModel: "old" } });
  const stale = await host.api.hostSettings();
  const late = Promise.withResolvers<typeof stale>();
  let reads = 0;
  const stop = startHostSettingsSync(
    desktop.store,
    { capabilities: HOST_CAPABILITIES },
    {
      api: {
        ...host.api,
        hostSettings: () =>
          ++reads === 2 ? late.promise : host.api.hostSettings(),
      } as never,
      delayMs: 0,
      events: desktop.events,
      offerOwn: false,
    },
  );
  try {
    await until(() => hostKeepsSettings(LOCAL_HOST_ID));
    desktop.deliver({ kind: "hostSettings", origin: "other" });
    desktop.store
      .getState()
      .setSettings((prev) => ({ ...prev, defaultModel: "new" }));
    await until(() => host.writes.length === 2);
    await host.api.updateHostSettings({
      settings: { changeCheckpoints: false },
    });
    late.resolve(stale);
    await until(() => reads === 3);
    expect(desktop.store.getState().settings).toMatchObject({
      defaultModel: "new",
      changeCheckpoints: false,
    });
    expect(host.writes).toHaveLength(3);
  } finally {
    stop();
  }
});

test("a change to settings alone does not send the MCP servers", async () => {
  const host = memoryHost(true);
  const desktop = client({ defaultModel: "gpt-5.5", mcpServers: [docs] });
  await host.api.updateHostSettings({ settings: { defaultModel: "gpt-5.5" } });
  host.writes.length = 0;
  const stop = startHostSettingsSync(
    desktop.store,
    { capabilities: HOST_CAPABILITIES },
    {
      api: host.api as never,
      delayMs: 0,
      events: desktop.events,
      offerOwn: false,
    },
  );
  await until(() => hostKeepsSettings(LOCAL_HOST_ID));
  desktop.store.getState().setSettings((settings) => ({
    ...settings,
    defaultModel: "gpt-5.4",
  }));
  await until(() => host.writes.length === 1);
  expect(host.writes[0]).toEqual({
    origin: expect.any(String),
    settings: { defaultModel: "gpt-5.4" },
  });
  stop();
});

test("a host with no settings takes this client's first change, then is followed", async () => {
  const host = memoryHost(false);
  const browser = client({ defaultModel: "gpt-5.5" });
  const stop = startHostSettingsSync(
    browser.store,
    { capabilities: HOST_CAPABILITIES },
    {
      api: host.api as never,
      delayMs: 0,
      events: browser.events,
      offerOwn: false,
    },
  );
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(host.writes).toEqual([]);
  expect(hostKeepsSettings(LOCAL_HOST_ID)).toBe(false);
  browser.store.getState().setSettings((settings) => ({
    ...settings,
    defaultPermissionMode: "ask",
  }));
  await until(() => hostKeepsSettings(LOCAL_HOST_ID));
  expect(host.writes[0]?.settings).toMatchObject({
    defaultModel: "gpt-5.5",
    defaultPermissionMode: "ask",
  });
  expect(browser.store.getState().settings.defaultModel).toBe("gpt-5.5");
  stop();
});
