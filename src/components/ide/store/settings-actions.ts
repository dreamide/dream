import {
  getProjectHostId,
  LOCAL_HOST_ID,
} from "@dream/protocol/catalog-entries.js";
import { apiClient } from "@/lib/api-client";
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
import type {
  IdeState,
  IdeStoreGet,
  IdeStoreSet,
  StoreActionDependencies,
} from "./ide-store-types";
import { writeCachedProviderModels } from "./provider-model-cache";
import {
  getProviderModelsErrorState,
  getProviderModelsFromResponse,
  markProviderModelsLoading,
  reconcileSettingsWithProviderModels,
  toggleProviderModelInSettings,
} from "./provider-model-state";
import {
  createRemoteSettingsActions,
  type RemoteSettingsActions,
} from "./remote-settings-actions";

const PROVIDER_MODELS_CACHE_TTL_MS = 5 * 60 * 1000;

const hasFreshProviderModels = (
  providerModels: IdeState["providerModels"],
): boolean => {
  if (!providerModels.fetchedAt) {
    return false;
  }

  const fetchedAt = Date.parse(providerModels.fetchedAt);
  if (Number.isNaN(fetchedAt)) {
    return false;
  }

  return Date.now() - fetchedAt < PROVIDER_MODELS_CACHE_TTL_MS;
};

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
export interface SettingsActions extends RemoteSettingsActions {
  setSettings: (
    updater: AppSettings | ((prev: AppSettings) => AppSettings),
  ) => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsSection: (section: SettingsSection) => void;
  setModelSearchQuery: (query: string) => void;
  toggleProviderModel: (
    provider: AiProvider,
    model: string,
    enabled?: boolean,
  ) => void;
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

export const createSettingsActions = (
  set: IdeStoreSet,
  get: IdeStoreGet,
  { api = apiClient }: StoreActionDependencies = {},
): SettingsActions => {
  const fetched = new WeakMap<object, number>();
  const providerModelsRefreshPromises = new Map<string, Promise<void>>();
  const cliUpdateCheckPromises = new Map<string, Promise<void>>();
  const cliUpgradePromises = new Map<string, Promise<CliUpgradeResult>>();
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
  // The newest model fetch started for each provider. Fetches overlap (an
  // all-provider refresh still running when an upgrade re-reads one CLI), and
  // one that started earlier can finish later; only the newest may write a
  // provider's state, so an old answer never replaces a newer one.
  let lastProviderModelsRequest = 0;
  const newestProviderModelsRequest = new Map<string, number>();

  return {
    ...createRemoteSettingsActions(set, get, api),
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

    toggleProviderModel: (provider, model, enabled) => {
      set((state) =>
        settleSettings(
          state,
          toggleProviderModelInSettings(
            state.settings,
            provider,
            model,
            enabled,
          ),
        ),
      );
    },

    refreshProviderModels: async ({
      force = false,
      provider,
      hostId = LOCAL_HOST_ID,
    } = {}) => {
      const existing = providersForHost(get(), hostId).providerModels;
      const requested = provider ? [provider] : ALL_PROVIDERS;
      const fresh =
        hostId === LOCAL_HOST_ID
          ? hasFreshProviderModels(existing)
          : requested.every(
              (item) =>
                Date.now() - (fetched.get(existing[item]) ?? 0) <
                PROVIDER_MODELS_CACHE_TTL_MS,
            );
      if (!force && fresh) {
        return;
      }

      const refreshKey = `${hostId}\0${provider ?? "all"}`;
      const existingRefreshPromise =
        providerModelsRefreshPromises.get(refreshKey);
      if (existingRefreshPromise) {
        return existingRefreshPromise;
      }

      lastProviderModelsRequest += 1;
      const request = lastProviderModelsRequest;
      for (const item of requested) {
        newestProviderModelsRequest.set(`${hostId}\0${item}`, request);
      }
      /** The requested providers no newer fetch has started for. */
      const stillNewest = () =>
        requested.filter(
          (item) =>
            newestProviderModelsRequest.get(`${hostId}\0${item}`) === request,
        );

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
            { hostId, signal: AbortSignal.timeout(30_000) },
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
            fetched.set(providerModels[item], Date.now());
          updateProviders(hostId, () => ({ providerModels }));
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
          void get().checkCliUpdates({ force, provider, hostId });
        } catch (error) {
          const message =
            error instanceof Error ? error.message : String(error);
          updateProviders(hostId, (state) => ({
            providerModels: stillNewest().reduce(
              (providerModels, item) =>
                getProviderModelsErrorState(providerModels, message, item),
              state.providerModels,
            ),
          }));
        } finally {
          providerModelsRefreshPromises.delete(refreshKey);
        }
      })();

      providerModelsRefreshPromises.set(refreshKey, refreshPromise);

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

      const checkKey = `${hostId}\0${provider ?? "all"}`;
      const existingCheckPromise = cliUpdateCheckPromises.get(checkKey);
      if (existingCheckPromise) {
        return existingCheckPromise;
      }

      const checkPromise = (async () => {
        try {
          const payload = await api.cliUpdates(
            { force, providers },
            { hostId },
          );
          updateProviders(hostId, (state) => ({
            cliLatestVersions: {
              ...state.cliLatestVersions,
              ...payload.latest,
            },
          }));
        } catch {
          // Update hints are best effort; the providers keep working without.
        } finally {
          cliUpdateCheckPromises.delete(checkKey);
        }
      })();

      cliUpdateCheckPromises.set(checkKey, checkPromise);
      return checkPromise;
    },

    upgradeCli: (provider, hostId = LOCAL_HOST_ID) => {
      const upgradeKey = `${hostId}\0${provider}`;
      const existingUpgradePromise = cliUpgradePromises.get(upgradeKey);
      if (existingUpgradePromise) {
        return existingUpgradePromise;
      }

      const upgradePromise = (async (): Promise<CliUpgradeResult> => {
        setCliUpgradeRunning(hostId, provider, true);
        try {
          const result = await api.cliUpgrade({ provider }, { hostId });
          if (!result.ok) {
            return { error: result.error, status: "failed" };
          }

          // Re-read the installed version so the card (and this result) reflect
          // what the updater actually did.
          await get().refreshProviderModels({ force: true, provider, hostId });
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
            error: error instanceof Error ? error.message : String(error),
            status: "failed",
          };
        } finally {
          setCliUpgradeRunning(hostId, provider, false);
          cliUpgradePromises.delete(upgradeKey);
        }
      })();

      cliUpgradePromises.set(upgradeKey, upgradePromise);
      return upgradePromise;
    },
  };
};
