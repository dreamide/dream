/**
 * Dream's Settings and its home host's Host settings (run defaults and MCP
 * servers, @dream/protocol/host-settings.js) as one: on a home host that
 * keeps them, Settings show the host's values, every change to them is
 * written to the host, and a change another client makes reaches this one
 * through the catalog channel (a `hostSettings` event, then a read).
 *
 * The first time the desktop meets a home host that keeps settings, it
 * offers the host its own; a host that already has settings keeps them,
 * and the desktop takes them instead. A host that has none yet is not
 * followed (its defaults would replace this client's own), and takes this
 * client's next change. Remote hosts supply their own MCP servers.
 *
 * Only what changed is written: the settings that changed, and the MCP
 * servers only when the list did, so a write never carries back what this
 * client could not read (a server's secret the host does not have).
 */

import { HOST_SETTING_KEYS } from "@dream/protocol/host-settings.js";
import type { HostSettingsResponse } from "@dream/protocol/types/host-settings.js";
import { apiClient } from "@/lib/api-client";
import { getCatalogEventsClient } from "@/lib/catalog-events";
import { CLIENT_ID } from "@/lib/client-id";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { AppSettings, McpServerConfig } from "@/types/ide";

/** The capability a host that keeps settings advertises. */
export const HOST_SETTINGS_CAPABILITY = "host-settings";

/** The hosts whose runs take their settings from the host. */
const keepingHosts = new Set<string>();

/**
 * Whether runs on `hostId` take their MCP servers and checkpoints setting
 * from the host, so a submission leaves them out.
 */
export const hostKeepsSettings = (hostId: string) => keepingHosts.has(hostId);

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
    HOST_SETTING_KEYS.filter((key) => key in settings).map((key) => [
      key,
      JSON.stringify((settings as unknown as Record<string, unknown>)[key]),
    ]),
  ),
});

/** What differs between `next` and `known`, as a write carries it. */
const changesOf = (settings: AppSettings, known: Known) => {
  const next = knownOf(settings);
  const changed = Object.keys(next.settings).filter(
    (key) => next.settings[key] !== known.settings[key],
  );
  return {
    mcpServers:
      next.mcpServers === known.mcpServers ? undefined : settings.mcpServers,
    settings:
      changed.length === 0
        ? undefined
        : Object.fromEntries(
            changed.map((key) => [
              key,
              (settings as unknown as Record<string, unknown>)[key],
            ]),
          ),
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

interface SyncDependencies {
  clearLegacyServers?: () => Promise<unknown>;
  api?: Pick<
    typeof apiClient,
    "hostSettings" | "importHostSettings" | "updateHostSettings"
  >;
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
    offerOwn = getClientPlatform().kind === "desktop",
    delayMs = 300,
  }: SyncDependencies = {},
): (() => void) => {
  if (!capabilities?.includes(HOST_SETTINGS_CAPABILITY)) return () => {};

  // What the host is known to hold, as Settings put it: what a change is
  // measured against. Null until the first read.
  let known: Known | null = null;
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
  // The settings last seen: the store changes for much else.
  let seen = store.getState().settings;

  const apply = (response: HostSettingsResponse) => {
    if (stopped) return;
    if (!response.initialized) {
      // Nothing to follow yet: this client's next change is the host's first.
      known ??= {
        mcpServers: JSON.stringify(seen.mcpServers),
        settings: {},
      };
      return;
    }
    keepingHosts.add(LOCAL_HOST_ID);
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
    try {
      const response = await api.hostSettings({});
      // A newer read, or a change made meanwhile, wins.
      if (read !== reads || pending || writing > 0) {
        readAgain = true;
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
      .then(() =>
        api.updateHostSettings({
          ...(settings ? { settings } : {}),
          ...(mcpServers ? { mcpServers } : {}),
          origin: CLIENT_ID,
        }),
      )
      .then(
        () => {
          // A host given its first settings is followed from now on.
          if (!keepingHosts.has(LOCAL_HOST_ID)) readAgain = true;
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
          settings: Object.fromEntries(
            HOST_SETTING_KEYS.filter(
              (key) => key in store.getState().settings,
            ).map((key) => [
              key,
              (store.getState().settings as unknown as Record<string, unknown>)[
                key
              ],
            ]),
          ),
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
    keepingHosts.delete(LOCAL_HOST_ID);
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
