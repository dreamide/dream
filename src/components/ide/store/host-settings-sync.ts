import { pickHostSettings } from "@dream/protocol/host-settings.js";
import type { HostSettingsResponse } from "@dream/protocol/types/host-settings.js";
import { type ApiClient, ApiError, apiClient } from "@/lib/api-client";
import { getCatalogEventsClient } from "@/lib/catalog-events";
import { CLIENT_ID } from "@/lib/client-id";
import { getClientPlatform } from "@/lib/connections/platform";
import type { AppSettings, McpServerConfig } from "@/types/ide";
import { getHostAccess, setHostAccess } from "./host-access";
import {
  HOST_SETTINGS_CAPABILITY,
  hostHasCapability,
} from "./host-capabilities";

export { HOST_SETTINGS_CAPABILITY };

let reportSaveError: ((error: unknown) => void) | null = null;
/**
 * Hears of each Host settings save that failed, until the returned stop. A
 * refusal is not one: it turns the controls read-only, which says why.
 */
export const onHostSettingsSaveError = (listener: (error: unknown) => void) => {
  reportSaveError = listener;
  return () => {
    if (reportSaveError === listener) reportSaveError = null;
  };
};

let initialized = false;
export const hostKeepsSettings = () => initialized;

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

const HOST_SETTINGS_TIMEOUT_MS = 15000;
const combineSignal = (signal?: AbortSignal) => {
  const timeout = AbortSignal.timeout(HOST_SETTINGS_TIMEOUT_MS);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
};

export type HostSettingsApi = Pick<
  ApiClient,
  "hostSettings" | "importHostSettings" | "updateHostSettings"
>;

export interface McpServerSnapshot {
  servers: McpServerConfig[];
  revision?: string;
}

const snapshotOf = (response: HostSettingsResponse): McpServerSnapshot => ({
  servers: settingsServers(response.mcpServers),
  revision: response.mcpRevision,
});

/** Reads the Host's MCP servers through the Host settings route. */
export const loadHostMcpServers = async ({
  api = apiClient,
  hasCapability = hostHasCapability,
  signal,
}: {
  api?: Pick<ApiClient, "hostSettings">;
  hasCapability?: (capability: string) => boolean;
  signal?: AbortSignal;
} = {}): Promise<McpServerSnapshot> => {
  if (!hasCapability(HOST_SETTINGS_CAPABILITY)) {
    throw new Error("This host does not support Host settings.");
  }
  const response = await api.hostSettings(
    {},
    { signal: combineSignal(signal) },
  );
  return snapshotOf(response);
};

export type MutateMcpServersResult = McpServerSnapshot & {
  status: "updated" | "conflict";
};

/**
 * Updates the Host's MCP servers with optimistic concurrency against
 * `expected`, tagging the write with `CLIENT_ID` so the home sync
 * loop does not self-echo.
 */
export const mutateHostMcpServers = async (
  expected: McpServerSnapshot,
  updater: (servers: McpServerConfig[]) => McpServerConfig[],
  {
    api = apiClient,
    hasCapability = hostHasCapability,
    signal,
  }: {
    api?: Pick<ApiClient, "hostSettings" | "updateHostSettings">;
    hasCapability?: (capability: string) => boolean;
    signal?: AbortSignal;
  } = {},
): Promise<MutateMcpServersResult> => {
  if (!hasCapability(HOST_SETTINGS_CAPABILITY)) {
    throw new Error("This host does not support Host settings.");
  }
  const reload = () => loadHostMcpServers({ api, hasCapability, signal });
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
      { signal: combineSignal(signal) },
    );
    return { ...snapshotOf(result), status: "updated" };
  } catch (error) {
    if (!(error instanceof ApiError && error.status === 409)) throw error;
    return { ...(await reload()), status: "conflict" };
  }
};

interface HostSettingsSyncHandle {
  ready: Promise<void>;
  refresh: () => Promise<void>;
}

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
  /** Hears of a save that failed, whose values are then put back. */
  onSaveError?: (error: unknown) => void;
  /** Receives readiness and refresh controls once sync begins. */
  onHandle?: (handle: HostSettingsSyncHandle) => void;
}

/**
 * Starts keeping `store`'s settings and the selected Host's as one, when the
 * selected Host's `capabilities` say it keeps settings. Returns the stop.
 */
export const startHostSettingsSync = (
  store: SettingsStore,
  { capabilities }: { capabilities: readonly string[] | undefined },
  {
    clearLegacyServers,
    api = apiClient,
    events = getCatalogEventsClient(),
    offerOwn = getClientPlatform().kind === "desktop" &&
      !getClientPlatform().desktop?.externalOrigin,
    delayMs = 300,
    onSaveError = (error) => reportSaveError?.(error),
    onHandle,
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
    initialized = true;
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
      console.warn("Unable to read the selected Host's settings.", error);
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
    // Refreshing a provider's models can change the picks with nobody editing.
    if (getHostAccess() === "view") {
      readAgain = true;
      settle();
      return;
    }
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
          if (!initialized) readAgain = true;
        },
        (error: unknown) => {
          console.warn("Unable to save the selected Host's settings.", error);
          if (error instanceof ApiError && error.status === 403)
            setHostAccess("view");
          else if (!stopped) onSaveError(error);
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
    const before = knownOf(seen);
    seen = state.settings;
    if (known === null) return;
    const now = JSON.stringify(knownOf(state.settings));
    // A change to this desktop's own settings is not the Host's, even on a
    // Host that has none yet, where every value still differs.
    if (now === JSON.stringify(known) || now === JSON.stringify(before)) return;
    edits++;
    if (pending) clearTimeout(pending);
    pending = setTimeout(push, delayMs);
  });
  const removeEvents = events.onEvent((event) => {
    if (event.kind === "hostSettings" && event.origin !== CLIENT_ID)
      void pull();
  });
  const removeResets = events.onReset(() => void pull());

  const ready = (async () => {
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
  onHandle?.({ ready, refresh: pull });

  return () => {
    stopped = true;
    initialized = false;
    if (pending) clearTimeout(pending);
    removeSubscription();
    removeEvents();
    removeResets();
  };
};

let homeStore: SettingsStore | null = null;
let stopHome: (() => void) | null = null;
let homeHandle: HostSettingsSyncHandle | null = null;

/** The store Dream's Settings live in, set once by the IDE store. */
export const configureHomeHostSettings = (store: SettingsStore) => {
  homeStore = store;
};

/** Resolves once the initial Host settings pull settles, if active. */
export const waitForHomeHostSettings = async () => {
  await homeHandle?.ready;
};

/** Pulls fresh Host settings from the selected Host (e.g. after resume). */
export const refreshHomeHostSettings = async () => {
  if (!homeHandle) return;
  await homeHandle.ready;
  await homeHandle.refresh();
};

/**
 * Follow Host settings after accepting the first catalog.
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
      onHandle: (handle) => {
        homeHandle = handle;
      },
    },
  );
};
