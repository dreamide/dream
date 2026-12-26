import {
  getProjectHostId,
  LOCAL_HOST_ID,
} from "@dream/protocol/catalog-entries.js";
import { type ApiResponseOf, apiClient } from "@/lib/api-client";
import { extractCliVersion, isCliUpdateAvailable } from "@/lib/cli-version";
import {
  areModelSettingsEqual,
  isProviderEnabled,
  settleModelSelection,
} from "@/lib/ide-defaults";
import type { AiProvider, AppSettings } from "@/types/ide";
import {
  ALL_PROVIDERS,
  type CliUpgradeResult,
  type SettingsSection,
} from "../ide-types";
import {
  type ProviderState,
  providersForHost,
  settingsForHost,
} from "./host-preferences";
import {
  createHostSettingsActions,
  type HostSettingsActions,
} from "./host-settings-sync";
import type {
  IdeState,
  IdeStoreGet,
  IdeStoreSet,
  StoreActionDependencies,
} from "./ide-store-types";
import { writeCachedProviderModels } from "./provider-model-cache";
import {
  DEFAULT_PROVIDER_MODELS,
  getProviderModelsErrorState,
  getProviderModelsFromResponse,
  markProviderModelsLoading,
  reconcileSettingsWithProviderModels,
} from "./provider-model-state";

const PROVIDER_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

/**
 * The store's change for new `settings`: the settings, and every open
 * project and chat whose model they settle (settleModelSelection in
 * model-selection.js). Projects and chats appear only when one moved.
 * Every write of settings goes through here, so no project or chat is left
 * on a model that is no longer offered.
 */
export const settleSettings = (
  state: Pick<IdeState, "chats" | "projects">,
  settings: AppSettings,
): Partial<Pick<IdeState, "chats" | "projects" | "settings">> => {
  // The home host's catalog must never rewrite a remote project's choices.
  const local = state.projects.filter(
    (p) => getProjectHostId(p) === LOCAL_HOST_ID,
  );
  const settled = settleModelSelection({
    chats: state.chats,
    projects: local,
    settings,
  });
  const moved = new Map(settled.projects.map((p) => [p.id, p]));
  return {
    settings: settled.settings,
    ...(settled.projects === local
      ? {}
      : { projects: state.projects.map((p) => moved.get(p.id) ?? p) }),
    ...(settled.chats === state.chats ? {} : { chats: settled.chats }),
  };
};

type ProviderModels = IdeState["providerModels"];

/** The settings and provider actions in the store (`IdeState`). */
export interface SettingsActions extends HostSettingsActions {
  setSettings: (
    updater: AppSettings | ((prev: AppSettings) => AppSettings),
  ) => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsSection: (section: SettingsSection) => void;
  setModelSearchQuery: (query: string) => void;
  refreshProviderModels: (options?: {
    hostId?: string;
    force?: boolean;
    provider?: AiProvider;
  }) => Promise<void>;
  setProviderModels: (
    updater: ProviderModels | ((prev: ProviderModels) => ProviderModels),
  ) => void;
  checkCliUpdates: (options?: {
    hostId?: string;
    force?: boolean;
    provider?: AiProvider;
  }) => Promise<void>;
  upgradeCli: (
    provider: AiProvider,
    hostId?: string,
  ) => Promise<CliUpgradeResult>;
}

const createProviderReads = () => ({
  listings: new Map<AiProvider | "all", Promise<void>>(),
  checks: new Map<AiProvider | "all", Promise<void>>(),
  newest: new Map<AiProvider, symbol>(),
  fetched: new Map<AiProvider, number>(),
  upgrades: new Map<AiProvider, Promise<CliUpgradeResult>>(),
});

export const createSettingsActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  {
    api = apiClient,
    connectionSignal,
  }: StoreActionDependencies & {
    connectionSignal: (hostId: string) => AbortSignal;
  },
): SettingsActions => {
  // Each connection owns its in-flight reads and freshness. Even if a
  // transport ignores abort, its late replies and cleanup stay isolated.
  const connections = new WeakMap<
    AbortSignal,
    ReturnType<typeof createProviderReads>
  >();
  const readsFor = (hostId: string) => {
    const signal = connectionSignal(hostId);
    if (signal.aborted) return;
    let reads = connections.get(signal);
    if (!reads) {
      reads = createProviderReads();
      connections.set(signal, reads);
      signal.addEventListener(
        "abort",
        () => {
          if (hostId === LOCAL_HOST_ID) {
            set({
              providerModels: DEFAULT_PROVIDER_MODELS,
              cliLatestVersions: {},
              cliUpgrades: {},
            });
          } else if (get().remoteProviders?.[hostId]) {
            const { [hostId]: _removed, ...remoteProviders } =
              get().remoteProviders;
            set({ remoteProviders });
          }
        },
        { once: true },
      );
    }
    return { signal, ...reads };
  };
  // An upgrade changes the Host. Never start another while it is in flight.
  const cliUpgradePromises = new Map<
    string,
    Promise<ApiResponseOf<"cliUpgrade">>
  >();
  const updateProviders = (
    hostId: string,
    change: (current: ProviderState) => Partial<ProviderState>,
  ) =>
    set((state) => {
      const current = providersForHost(state, hostId);
      const patch = change(current);
      return hostId === LOCAL_HOST_ID
        ? patch
        : {
            remoteProviders: {
              ...state.remoteProviders,
              [hostId]: { ...current, ...patch },
            },
          };
    });
  const setCliUpgradeRunning = (
    hostId: string,
    provider: AiProvider,
    running: boolean,
  ) =>
    updateProviders(hostId, (state) => ({
      cliUpgrades: { ...state.cliUpgrades, [provider]: running },
    }));

  return {
    ...createHostSettingsActions(set, get, { api, connectionSignal }),
    setSettings: (updater) => {
      set((state) =>
        settleSettings(
          state,
          typeof updater === "function" ? updater(state.settings) : updater,
        ),
      );
    },

    setSettingsOpen: (open) => set({ settingsOpen: open }),
    setSettingsSection: (section) => set({ settingsSection: section }),
    setModelSearchQuery: (query) => set({ modelSearchQuery: query }),

    refreshProviderModels: async ({
      force = false,
      provider,
      hostId = LOCAL_HOST_ID,
    } = {}) => {
      const reads = readsFor(hostId);
      if (!reads) return;
      const { signal, listings, fetched, newest } = reads;
      const requested = provider ? [provider] : ALL_PROVIDERS;
      const fresh = requested.every((item) => {
        const at = fetched.get(item);
        return (
          at !== undefined && Date.now() - at < PROVIDER_MODELS_CACHE_TTL_MS
        );
      });
      if (!force && fresh) {
        return;
      }

      const refreshKey = provider ?? "all";
      const existingRefreshPromise = listings.get(refreshKey);
      if (existingRefreshPromise) return existingRefreshPromise;

      // An all-provider listing can overlap a newer single CLI refresh.
      const request = Symbol();
      for (const item of requested) {
        newest.set(item, request);
        fetched.delete(item);
      }
      const stillNewest = () =>
        signal.aborted
          ? []
          : requested.filter((item) => newest.get(item) === request);

      const refreshPromise = (async () => {
        if (
          force ||
          !providersForHost(get(), hostId).providerModels.fetchedAt
        ) {
          updateProviders(hostId, (state) => ({
            providerModels: markProviderModelsLoading(
              state.providerModels,
              provider,
            ),
          }));
        }

        try {
          const payload = await api.providerModels(
            { force, provider },
            {
              hostId,
              signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
            },
          );
          const current = stillNewest();
          if (current.length === 0) {
            return;
          }
          const providerModels = getProviderModelsFromResponse(
            {
              ...Object.fromEntries(
                current.map((item) => [item, payload[item]]),
              ),
              fetchedAt: payload.fetchedAt,
            },
            providersForHost(get(), hostId).providerModels,
          );

          for (const item of current)
            if (payload[item]) fetched.set(item, Date.now());
          updateProviders(hostId, () => ({ providerModels }));
          if (signal.aborted) return;
          if (hostId === LOCAL_HOST_ID) {
            writeCachedProviderModels(providerModels);

            // Reconcile selected models
            set((state) => {
              const nextSettings = reconcileSettingsWithProviderModels(
                state.settings,
                providerModels,
              );

              if (areModelSettingsEqual(nextSettings, state.settings)) {
                return state;
              }

              return settleSettings(state, nextSettings);
            });
          }
          if (!signal.aborted)
            void get().checkCliUpdates({ force, provider, hostId });
        } catch (error) {
          const current = stillNewest();
          if (current.length === 0) return;
          const message =
            error instanceof Error ? error.message : String(error);
          updateProviders(hostId, (state) => ({
            providerModels: current.reduce(
              (providerModels, item) =>
                getProviderModelsErrorState(providerModels, message, item),
              state.providerModels,
            ),
          }));
        } finally {
          listings.delete(refreshKey);
        }
      })();

      listings.set(refreshKey, refreshPromise);

      return refreshPromise;
    },

    setProviderModels: (updater) => {
      set((state) => ({
        providerModels:
          typeof updater === "function"
            ? updater(state.providerModels)
            : updater,
      }));
    },

    // The server caches release lookups, so this is cheap to call often.
    checkCliUpdates: async ({
      force = false,
      provider,
      hostId = LOCAL_HOST_ID,
    } = {}) => {
      const { providerModels } = providersForHost(get(), hostId);
      const settings = settingsForHost(get(), hostId);
      const providers = (provider ? [provider] : ALL_PROVIDERS).filter(
        (candidate) =>
          providerModels[candidate].installed &&
          isProviderEnabled(candidate, settings),
      );
      if (providers.length === 0) {
        return;
      }

      const reads = readsFor(hostId);
      if (!reads) return;
      const { checks, signal } = reads;
      const checkKey = provider ?? "all";
      const existingCheckPromise = checks.get(checkKey);
      if (existingCheckPromise) {
        return existingCheckPromise;
      }

      const checkPromise = (async () => {
        try {
          const payload = await api.cliUpdates(
            { force, providers },
            { hostId, signal },
          );
          if (signal.aborted) return;
          updateProviders(hostId, (state) => ({
            cliLatestVersions: {
              ...state.cliLatestVersions,
              ...payload.latest,
            },
          }));
        } catch {
          // Update hints are best effort; the providers keep working without.
        } finally {
          checks.delete(checkKey);
        }
      })();

      checks.set(checkKey, checkPromise);
      return checkPromise;
    },

    upgradeCli: (provider, hostId = LOCAL_HOST_ID) => {
      const upgradeKey = `${hostId}\0${provider}`;
      const reads = readsFor(hostId);
      if (!reads)
        return Promise.resolve({
          error: "Host disconnected.",
          status: "failed",
        });
      const { signal, upgrades } = reads;
      const existing = upgrades.get(provider);
      if (existing) return existing;
      const upgradePromise = (async (): Promise<CliUpgradeResult> => {
        setCliUpgradeRunning(hostId, provider, true);
        try {
          // Share the Host mutation, but verify the installed version on
          // the connection of each explicit caller.
          let running = cliUpgradePromises.get(upgradeKey);
          if (!running) {
            running = api.cliUpgrade({ provider }, { hostId }).finally(() => {
              cliUpgradePromises.delete(upgradeKey);
            });
            cliUpgradePromises.set(upgradeKey, running);
          }
          const result = await running;
          signal.throwIfAborted();
          if (!result.ok) {
            return { error: result.error, status: "failed" };
          }

          // Re-read the installed version so the card (and this result) reflect
          // what the updater actually did.
          await get().refreshProviderModels({ force: true, provider, hostId });
          signal.throwIfAborted();
          const { cliLatestVersions, providerModels } = providersForHost(
            get(),
            hostId,
          );
          const installedVersion = providerModels[provider].version;
          return {
            status: isCliUpdateAvailable(
              installedVersion,
              cliLatestVersions[provider],
            )
              ? "unchanged"
              : "updated",
            version: extractCliVersion(installedVersion),
          };
        } catch (error) {
          return {
            error: signal.aborted
              ? "Host disconnected."
              : error instanceof Error
                ? error.message
                : String(error),
            status: "failed",
          };
        } finally {
          if (!signal.aborted) setCliUpgradeRunning(hostId, provider, false);
          upgrades.delete(provider);
        }
      })();

      upgrades.set(provider, upgradePromise);
      return upgradePromise;
    },
  };
};
