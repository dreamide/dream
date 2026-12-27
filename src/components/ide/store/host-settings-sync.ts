/**
 * Unified client-side Host settings module:
 *  - Home host synchronization (debounced write, one-time desktop import,
 *    legacy MCP server retirement, and catalog `hostSettings` event pulls)
 *  - Remote host run-preference overrides (fail-closed initial read,
 *    serialized updates, legacy first-write snapshot seeding, `"inherit"`)
 *  - Per-Host MCP server reads and compare-and-swap updates with `CLIENT_ID`
 *    origin and timeout/capability guards
 *
 * One diff helper (`diffHostSettings`) over `@dream/protocol/host-settings.js`
 * drives both local and remote updates; callers ask `hostSettingsStatus` and
 * `updateHostSettings(hostId, ...)` instead of branching on local vs remote.
 */

import { pickHostSettings } from "@dream/protocol/host-settings.js";
import type { HostSettingsResponse } from "@dream/protocol/types/host-settings.js";
import { type ApiClient, ApiError, apiClient } from "@/lib/api-client";
import { getCatalogEventsClient } from "@/lib/catalog-events";
import { CLIENT_ID } from "@/lib/client-id";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { AppSettings, McpServerConfig } from "@/types/ide";
import {
  HOST_SETTINGS_CAPABILITY,
  hostHasCapability,
} from "./host-capabilities";
import {
  type RemoteSettings,
  remotePreferences,
  settingsForHost,
} from "./host-preferences";
import type { IdeState, IdeStoreGet, IdeStoreSet } from "./ide-store-types";

export { HOST_SETTINGS_CAPABILITY };

const HOST_SETTINGS_TIMEOUT_MS = 15_000;

/** Home host initialization tracking (a home host starts uninitialized until seeded). */
const keepingHomeHosts = new Set<string>();

/**
 * Whether runs on `hostId` take their MCP servers and checkpoints setting
 * from the host, so a submission leaves them out.
 */
export const hostKeepsSettings = (
  hostId: string,
  hasCapability = hostHasCapability,
) =>
  hostId === LOCAL_HOST_ID
    ? keepingHomeHosts.has(LOCAL_HOST_ID)
    : hasCapability(hostId, HOST_SETTINGS_CAPABILITY);

interface SettingsStore {
  getState: () => {
    settings: AppSettings;
    setSettings: (updater: (prev: AppSettings) => AppSettings) => void;
  };
  subscribe: (
    listener: (state: { settings: AppSettings }) => void,
  ) => () => void;
}

/** Each Host setting's value, as JSON text, and the MCP servers'. */
interface Known {
  settings: Record<string, string>;
  mcpServers: string;
}

const knownOf = (settings: AppSettings): Known => ({
  mcpServers: JSON.stringify(settings.mcpServers),
  settings: Object.fromEntries(
    Object.entries(pickHostSettings(settings)).map(([key, value]) => [
      key,
      JSON.stringify(value),
    ]),
  ),
});

/** Host-setting keys whose values differ between `before` and `after`. */
export const diffHostSettings = (
  before: object,
  after: object,
): Record<string, unknown> => {
  const prev = pickHostSettings(before as Record<string, unknown>);
  const next = pickHostSettings(after as Record<string, unknown>);
  return Object.fromEntries(
    Object.entries(next).filter(
      ([key, value]) => JSON.stringify(value) !== JSON.stringify(prev[key]),
    ),
  );
};

/** What differs between `next` and `known`, as a write carries it. */
const changesOf = (settings: AppSettings, known: Known) => {
  const next = knownOf(settings);
  const changed = Object.keys(next.settings).filter(
    (key) => next.settings[key] !== known.settings[key],
  );
  const picked = pickHostSettings(settings);
  return {
    mcpServers:
      next.mcpServers === known.mcpServers ? undefined : settings.mcpServers,
    settings:
      changed.length === 0
        ? undefined
        : Object.fromEntries(changed.map((key) => [key, picked[key]])),
  };
};

/** A host's MCP servers as Settings keep them. */
export const settingsServers = (
  servers: HostSettingsResponse["mcpServers"],
): McpServerConfig[] =>
  servers.map(
    ({
      envKeys: _env,
      headerKeys: _headers,
      secretsMissing: _missing,
      ...server
    }) => server,
  );

const combineSignal = (signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(HOST_SETTINGS_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
};

export type HostSettingsApi = Pick<
  ApiClient,
  "hostSettings" | "importHostSettings" | "updateHostSettings"
>;

export interface HostSettingsStatus {
  supported: boolean;
  loading: boolean;
  error?: string;
  saving: boolean;
  canInherit: boolean;
  hasOverrides: boolean;
}

/** UI-facing status for editing `hostId`'s run preferences. */
export const hostSettingsStatus = (
  state: Pick<IdeState, "remoteSettings">,
  hostId: string,
  hasCapability = hostHasCapability,
): HostSettingsStatus => {
  if (hostId === LOCAL_HOST_ID) {
    return {
      canInherit: false,
      hasOverrides: false,
      loading: false,
      saving: false,
      supported: true,
    };
  }
  if (!hasCapability(hostId, HOST_SETTINGS_CAPABILITY)) {
    return {
      canInherit: false,
      hasOverrides: false,
      loading: false,
      saving: false,
      supported: false,
    };
  }
  const remote = state.remoteSettings[hostId];
  return {
    canInherit: Boolean(remote?.canInherit),
    error: remote?.error,
    hasOverrides: Boolean(remote && Object.keys(remote.overrides).length > 0),
    loading: !remote,
    saving: Boolean(remote?.saving),
    supported: true,
  };
};

export interface McpServerSnapshot {
  servers: McpServerConfig[];
  revision?: string;
}

const snapshotOf = (response: HostSettingsResponse): McpServerSnapshot => ({
  servers: settingsServers(response.mcpServers),
  revision: response.mcpRevision,
});

/** Reads `hostId`'s MCP servers through the Host settings route. */
export const loadHostMcpServers = async (
  hostId: string,
  {
    api = apiClient,
    hasCapability = hostHasCapability,
    signal,
  }: {
    api?: Pick<ApiClient, "hostSettings">;
    hasCapability?: (hostId: string, capability: string) => boolean;
    signal?: AbortSignal;
  } = {},
): Promise<McpServerSnapshot> => {
  if (
    hostId !== LOCAL_HOST_ID &&
    !hasCapability(hostId, HOST_SETTINGS_CAPABILITY)
  ) {
    throw new Error("This host does not support Host settings.");
  }
  const response = await api.hostSettings(
    {},
    { hostId, signal: combineSignal(signal) },
  );
  return snapshotOf(response);
};

export type MutateMcpServersResult = McpServerSnapshot & {
  status: "updated" | "conflict";
};

/**
 * Updates `hostId`'s MCP servers with optimistic concurrency against
 * `expected`, tagging the write with `CLIENT_ID` so the home sync
 * loop does not self-echo.
 */
export const mutateHostMcpServers = async (
  hostId: string,
  expected: McpServerSnapshot,
  updater: (servers: McpServerConfig[]) => McpServerConfig[],
  {
    api = apiClient,
    hasCapability = hostHasCapability,
    signal,
  }: {
    api?: Pick<ApiClient, "hostSettings" | "updateHostSettings">;
    hasCapability?: (hostId: string, capability: string) => boolean;
    signal?: AbortSignal;
  } = {},
): Promise<MutateMcpServersResult> => {
  if (
    hostId !== LOCAL_HOST_ID &&
    !hasCapability(hostId, HOST_SETTINGS_CAPABILITY)
  ) {
    throw new Error("This host does not support Host settings.");
  }
  const reload = () =>
    loadHostMcpServers(hostId, { api, hasCapability, signal });
  // Older Hosts can only check for edits that already landed before our read.
  if (expected.revision === undefined) {
    const current = await reload();
    if (JSON.stringify(current.servers) !== JSON.stringify(expected.servers)) {
      return { ...current, status: "conflict" };
    }
    expected = current;
  }
  try {
    const result = await api.updateHostSettings(
      {
        mcpServers: updater([...expected.servers]),
        expectedMcpRevision: expected.revision,
        origin: CLIENT_ID,
      },
      { hostId, signal: combineSignal(signal) },
    );
    return { ...snapshotOf(result), status: "updated" };
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409)) throw error;
    return { ...(await reload()), status: "conflict" };
  }
};

export interface HostSettingsActions {
  refreshRemoteSettings: (hostId: string) => Promise<void>;
  changeRemoteSettings: (
    hostId: string,
    update: ((settings: AppSettings) => AppSettings) | "inherit",
  ) => Promise<void>;
  /** Updates run preferences for either the home host or a remote host. */
  updateHostSettings: (
    hostId: string,
    update: ((settings: AppSettings) => AppSettings) | "inherit",
  ) => Promise<void>;
}

// A transport may ignore cancellation. Release catalog and settings callers
// immediately and keep observing the original promise in case it rejects.
async function untilAborted<T>(signal: AbortSignal, request: Promise<T>) {
  const retired = Promise.withResolvers<never>();
  const abort = () => retired.reject(signal.reason);
  signal.addEventListener("abort", abort, { once: true });
  if (signal.aborted) abort();
  try {
    return await Promise.race([request, retired.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

export const createHostSettingsActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  {
    api = apiClient,
    hasCapability = hostHasCapability,
    connectionSignal,
  }: {
    api?: Pick<ApiClient, "hostSettings" | "updateHostSettings">;
    hasCapability?: (hostId: string, capability: string) => boolean;
    connectionSignal: (hostId: string) => AbortSignal;
  },
): HostSettingsActions => {
  // A connection owns both ordering and pending work. A replacement can
  // read immediately even when a retired transport ignores cancellation.
  const connections = new WeakMap<
    AbortSignal,
    {
      generation: number;
      write?: Promise<void>;
    }
  >();
  const forConnection = (hostId: string) => {
    const signal = connectionSignal(hostId);
    if (signal.aborted) return;
    let work = connections.get(signal);
    if (!work) {
      work = { generation: 0 };
      connections.set(signal, work);
      signal.addEventListener(
        "abort",
        () => {
          const current = get().remoteSettings[hostId];
          if (current?.saving) put(hostId, { ...current, saving: false });
        },
        { once: true },
      );
    }
    return { signal, work };
  };
  const put = (id: string, value: RemoteSettings) =>
    set((state) => ({
      remoteSettings: { ...state.remoteSettings, [id]: value },
    }));

  const refreshRemoteSettings = async (hostId: string) => {
    if (
      hostId === LOCAL_HOST_ID ||
      !hasCapability(hostId, HOST_SETTINGS_CAPABILITY)
    )
      return;
    const connection = forConnection(hostId);
    if (!connection) return;
    const { signal, work } = connection;
    const generation = ++work.generation;
    const current = () => !signal.aborted && generation === work.generation;
    if (work.write) await work.write;
    if (!current()) return;
    try {
      const deadline = combineSignal(signal);
      const result = await untilAborted(
        deadline,
        api.hostSettings({}, { hostId, signal: deadline }),
      );
      if (current()) put(hostId, remotePreferences(result));
    } catch (error) {
      if (current())
        put(hostId, {
          ...(get().remoteSettings[hostId] ?? {
            // A failed initial read must not grant the home's permissions.
            overrides: { defaultPermissionMode: "ask" },
            canInherit: false,
          }),
          error: String(error),
        });
    }
  };

  const changeRemoteSettings: HostSettingsActions["changeRemoteSettings"] =
    async (hostId, update) => {
      const current = get().remoteSettings[hostId];
      if (
        !current ||
        current.saving ||
        hostId === LOCAL_HOST_ID ||
        !get().hosts[hostId]?.loaded
      )
        return;
      const before = settingsForHost(get(), hostId);
      const inherit = update === "inherit";
      if (inherit && !current.canInherit) return;
      const previous = pickHostSettings(before);
      const changes = inherit ? {} : diffHostSettings(before, update(before));
      if (!inherit && !Object.keys(changes).length) return;
      const connection = forConnection(hostId);
      if (!connection) return;
      const { signal, work } = connection;
      work.generation++;
      put(hostId, { ...current, error: undefined, saving: true });
      // Legacy hosts return a full snapshot after their first write. Seed
      // their other preferences too so they do not revert to built-in defaults.
      const firstLegacyWrite =
        !current.canInherit && !Object.keys(current.overrides).length;
      const write = untilAborted(
        signal,
        api.updateHostSettings(
          {
            origin: CLIENT_ID,
            ...(inherit
              ? { inherit: Object.keys(current.overrides) }
              : {
                  settings: firstLegacyWrite
                    ? { ...previous, ...changes }
                    : changes,
                }),
          },
          { hostId, signal },
        ),
      )
        .then(
          (result) => {
            if (!signal.aborted) put(hostId, remotePreferences(result));
          },
          (error: unknown) => {
            if (!signal.aborted)
              put(hostId, { ...current, error: String(error) });
          },
        )
        .finally(() => {
          if (work.write === write) work.write = undefined;
        });
      work.write = write;
      await write;
    };

  return {
    changeRemoteSettings,
    refreshRemoteSettings,
    updateHostSettings: async (hostId, update) => {
      if (hostId === LOCAL_HOST_ID) {
        if (typeof update === "function") get().setSettings(update);
        return;
      }
      await changeRemoteSettings(hostId, update);
    },
  };
};

interface SyncDependencies {
  clearLegacyServers?: () => Promise<unknown>;
  api?: HostSettingsApi;
  events?: Pick<
    ReturnType<typeof getCatalogEventsClient>,
    "onEvent" | "onReset"
  >;
  /** Whether this client offers its own settings: the desktop does. */
  offerOwn?: boolean;
  /** How long a change waits for the next before it is written. */
  delayMs?: number;
}

/**
 * Starts keeping `store`'s settings and the home host's as one, when the
 * home host's `capabilities` say it keeps settings. Returns the stop.
 */
export const startHostSettingsSync = (
  store: SettingsStore,
  { capabilities }: { capabilities: readonly string[] | undefined },
  {
    clearLegacyServers,
    api = apiClient,
    events = getCatalogEventsClient(LOCAL_HOST_ID),
    offerOwn = getClientPlatform().kind === "desktop" &&
      !getClientPlatform().desktop?.externalOrigin,
    delayMs = 300,
  }: SyncDependencies = {},
): (() => void) => {
  if (!capabilities?.includes(HOST_SETTINGS_CAPABILITY)) return () => {};

  // What the host is known to hold, as Settings put it: what a change is
  // measured against. Null until the first read.
  let known: Known | null = null;
  let mcpRevision: string | undefined;
  let retireLegacy = store.getState().settings.mcpServers.length > 0;
  let stopped = false;
  // The host's values being put into Settings: not a change of this
  // client's.
  let applying = false;
  let pending: ReturnType<typeof setTimeout> | null = null;
  // Writes go one at a time; a read waits for them (and for a change still
  // to be written), so an older read never puts back what was just changed.
  let writes = Promise.resolve();
  let writing = 0;
  let readAgain = false;
  let reads = 0;
  let edits = 0;
  // The settings last seen: the store changes for much else.
  let seen = store.getState().settings;

  const apply = (response: HostSettingsResponse) => {
    if (stopped) return;
    mcpRevision = response.mcpRevision;
    if (!response.initialized) {
      // Nothing to follow yet: this client's next change is the host's first.
      known ??= {
        mcpServers: JSON.stringify(seen.mcpServers),
        settings: {},
      };
      return;
    }
    keepingHomeHosts.add(LOCAL_HOST_ID);
    if (retireLegacy && clearLegacyServers) {
      retireLegacy = false;
      void clearLegacyServers().catch((error: unknown) => {
        retireLegacy = true;
        console.warn("Unable to clear legacy MCP settings.", error);
      });
    }
    applying = true;
    try {
      store.getState().setSettings((previous) => ({
        ...previous,
        ...(response.settings as Partial<AppSettings>),
        mcpServers: settingsServers(response.mcpServers),
      }));
    } finally {
      applying = false;
    }
    seen = store.getState().settings;
    known = knownOf(seen);
  };

  const pull = async () => {
    if (pending || writing > 0) {
      readAgain = true;
      return;
    }
    const read = ++reads;
    const atEdit = edits;
    try {
      const response = await api.hostSettings({});
      // A newer read, or a change made meanwhile, wins.
      if (stopped || read !== reads) return;
      if (atEdit !== edits || pending || writing > 0) {
        // The save may already have finished. Fetch the merged Host result
        // so another client's independent changes still arrive.
        readAgain = true;
        settle();
        return;
      }
      apply(response);
    } catch (error) {
      console.warn("Unable to read the home host's settings.", error);
    }
  };

  const settle = () => {
    if (writing > 0 || pending || !readAgain) return;
    readAgain = false;
    void pull();
  };

  const push = () => {
    pending = null;
    if (stopped || known === null) return;
    const { settings, mcpServers } = changesOf(
      store.getState().settings,
      known,
    );
    known = knownOf(store.getState().settings);
    if (settings === undefined && mcpServers === undefined) {
      settle();
      return;
    }
    writing += 1;
    writes = writes
      .then(async () => {
        // A stale server edit must not discard independent run defaults.
        if (settings)
          await api.updateHostSettings({ settings, origin: CLIENT_ID });
        if (mcpServers) {
          const response = await api.updateHostSettings({
            mcpServers,
            expectedMcpRevision: mcpRevision,
            origin: CLIENT_ID,
          });
          mcpRevision = response.mcpRevision;
        }
      })
      .then(
        () => {
          // A host given its first settings is followed from now on.
          if (!keepingHomeHosts.has(LOCAL_HOST_ID)) readAgain = true;
        },
        (error: unknown) => {
          console.warn("Unable to save the home host's settings.", error);
          // Read back what the host has, rather than show what it does not.
          readAgain = true;
        },
      )
      .finally(() => {
        writing -= 1;
        settle();
      });
  };

  const removeSubscription = store.subscribe((state) => {
    if (applying || state.settings === seen) return;
    seen = state.settings;
    if (known === null) return;
    const now = knownOf(state.settings);
    if (JSON.stringify(now) === JSON.stringify(known)) return;
    edits++;
    if (pending) clearTimeout(pending);
    pending = setTimeout(push, delayMs);
  });
  const removeEvents = events.onEvent((event) => {
    if (event.kind === "hostSettings" && event.origin !== CLIENT_ID)
      void pull();
  });
  const removeResets = events.onReset(() => void pull());

  void (async () => {
    // The desktop's own settings are offered once; the host takes them only
    // when it has none.
    if (offerOwn) {
      try {
        await api.importHostSettings({
          mcpServers: store.getState().settings.mcpServers,
          settings: pickHostSettings(store.getState().settings),
          origin: CLIENT_ID,
        });
      } catch (error) {
        console.warn(
          "Unable to offer this desktop's settings to its host.",
          error,
        );
      }
    }
    await pull();
  })();

  return () => {
    stopped = true;
    keepingHomeHosts.delete(LOCAL_HOST_ID);
    if (pending) clearTimeout(pending);
    removeSubscription();
    removeEvents();
    removeResets();
  };
};

let homeStore: SettingsStore | null = null;
let stopHome: (() => void) | null = null;

/** The store Dream's Settings live in, set once by the IDE store. */
export const configureHomeHostSettings = (store: SettingsStore) => {
  homeStore = store;
};

/**
 * The home host's catalog was accepted (at startup, or later for a browser
 * client whose host was away): its settings are followed from then on, when
 * it keeps them.
 */
export const homeHostAccepted = (
  capabilities: readonly string[] | undefined,
) => {
  if (
    !homeStore ||
    stopHome ||
    !capabilities?.includes(HOST_SETTINGS_CAPABILITY)
  )
    return;
  stopHome = startHostSettingsSync(
    homeStore,
    { capabilities },
    {
      clearLegacyServers: () =>
        getClientPlatform().workspace.saveChanges({
          config: { "settings.mcpServers": [] },
        }),
    },
  );
};
