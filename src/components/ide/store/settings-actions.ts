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
import { hostHasCapability } from "./host-capabilities";
import type { ProviderState } from "./host-preferences";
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
const PLAN_USAGE_TTL_MS = 5 * 60_000;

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
  const local = state.projects;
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
export interface SettingsActions {
  setSettings: (
    updater: AppSettings | ((prev: AppSettings) => AppSettings),
  ) => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsSection: (section: SettingsSection) => void;
  setModelSearchQuery: (query: string) => void;
  refreshPlanUsage: (
    provider: AiProvider,
    options?: { force?: boolean },
  ) => Promise<void>;
  refreshProviderModels: (options?: {
    force?: boolean;
    provider?: AiProvider;
  }) => Promise<void>;
  setProviderModels: (
    updater: ProviderModels | ((prev: ProviderModels) => ProviderModels),
  ) => void;
  checkCliUpdates: (options?: {
    force?: boolean;
    provider?: AiProvider;
  }) => Promise<void>;
  upgradeCli: (provider: AiProvider) => Promise<CliUpgradeResult>;
}

const createProviderReads = () => ({
  usage: new Map<AiProvider, Promise<void>>(),
  // Only a reply received on this connection can postpone a refresh.
  usageRefreshAt: new WeakMap<ApiResponseOf<"providerUsageLimits">, number>(),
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
    connectionSignal: () => AbortSignal;
  },
): SettingsActions => {
  // Each connection owns its in-flight reads and freshness. Even if a
  // transport ignores abort, its late replies and cleanup stay isolated.
  const connections = new WeakMap<
    AbortSignal,
    ReturnType<typeof createProviderReads>
  >();
  const readsFor = () => {
    const signal = connectionSignal();
    if (signal.aborted) return;
    let reads = connections.get(signal);
    if (!reads) {
      reads = createProviderReads();
      connections.set(signal, reads);
      signal.addEventListener(
        "abort",
        () => {
          set({
            providerModels: DEFAULT_PROVIDER_MODELS,
            refreshingPlans: new Set(),
            cliLatestVersions: {},
            cliUpgrades: {},
          });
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
    change: (current: ProviderState) => Partial<ProviderState>,
  ) => set(change);
  const setCliUpgradeRunning = (provider: AiProvider, running: boolean) =>
    updateProviders((state) => ({
      cliUpgrades: { ...state.cliUpgrades, [provider]: running },
    }));

  return {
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

    refreshPlanUsage: async (provider, { force } = {}) => {
      const reads = readsFor();
      if (!reads) return;
      const { usage, usageRefreshAt, signal } = reads;
      const cached = get().planUsage[provider];
      if (!force && cached && Date.now() < (usageRefreshAt.get(cached) ?? 0))
        return;
      const pending = usage.get(provider);
      if (pending) return pending;

      // The connection owns the request. Closing a card stops its timer,
      // but another workspace can still use the reply or join the read.
      const request = api
        .providerUsageLimits({ provider, planOnly: true, force }, { signal })
        .then((result) => {
          // Older Hosts merge local stats errors into successful Go reads.
          if (
            provider === "opencode" &&
            result.limits?.length &&
            !hostHasCapability("plan-usage")
          ) {
            return { ...result, error: null };
          }
          return result;
        })
        .catch(
          (error: unknown): ApiResponseOf<"providerUsageLimits"> => ({
            error: error instanceof Error ? error.message : null,
            status: "unavailable",
          }),
        )
        .then((reply) => {
          if (signal.aborted) return;
          const now = Date.now();
          const fetched = Date.parse(reply.fetchedAt ?? "");
          const fresh =
            reply.limits?.length &&
            !reply.error &&
            reply.status !== "unavailable";
          const timestamp = Number.isFinite(fetched) ? fetched : now;
          // A failed refresh can be an empty response or a Host fallback.
          // Neither should displace the last good reading or shift its resets.
          const result: ApiResponseOf<"providerUsageLimits"> =
            !fresh && cached?.limits?.length
              ? {
                  ...cached,
                  error: reply.error,
                  status: "unavailable",
                }
              : {
                  ...reply,
                  fetchedAt: new Date(timestamp).toISOString(),
                };
          usageRefreshAt.set(
            result,
            fresh ? Math.min(timestamp, now) + PLAN_USAGE_TTL_MS : now + 30_000,
          );
          set((state) => ({
            planUsage: {
              ...state.planUsage,
              [provider]: result,
            },
          }));
        })
        .finally(() => {
          usage.delete(provider);
          if (!signal.aborted) set({ refreshingPlans: new Set(usage.keys()) });
        });
      usage.set(provider, request);
      set({ refreshingPlans: new Set(usage.keys()) });
      return request;
    },

    refreshProviderModels: async ({ force = false, provider } = {}) => {
      const reads = readsFor();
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
        if (force || !get().providerModels.fetchedAt) {
          updateProviders((state) => ({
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
            get().providerModels,
          );

          for (const item of current)
            if (payload[item]) fetched.set(item, Date.now());
          updateProviders(() => ({ providerModels }));
          if (signal.aborted) return;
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
          if (!signal.aborted) void get().checkCliUpdates({ force, provider });
        } catch (error) {
          const current = stillNewest();
          if (current.length === 0) return;
          const message =
            error instanceof Error ? error.message : String(error);
          updateProviders((state) => ({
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
    checkCliUpdates: async ({ force = false, provider } = {}) => {
      const { providerModels } = get();
      const settings = get().settings;
      const providers = (provider ? [provider] : ALL_PROVIDERS).filter(
        (candidate) =>
          providerModels[candidate].installed &&
          isProviderEnabled(candidate, settings),
      );
      if (providers.length === 0) {
        return;
      }

      const reads = readsFor();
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
            { signal },
          );
          if (signal.aborted) return;
          updateProviders((state) => ({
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

    upgradeCli: (provider) => {
      const upgradeKey = provider;
      const reads = readsFor();
      if (!reads)
        return Promise.resolve({
          error: "Host disconnected.",
          status: "failed",
        });
      const { signal, upgrades } = reads;
      const existing = upgrades.get(provider);
      if (existing) return existing;
      const upgradePromise = (async (): Promise<CliUpgradeResult> => {
        setCliUpgradeRunning(provider, true);
        try {
          // Share the Host mutation, but verify the installed version on
          // the connection of each explicit caller.
          let running = cliUpgradePromises.get(upgradeKey);
          if (!running) {
            running = api.cliUpgrade({ provider }, {}).finally(() => {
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
          await get().refreshProviderModels({ force: true, provider });
          signal.throwIfAborted();
          const { cliLatestVersions, providerModels } = get();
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
          if (!signal.aborted) setCliUpgradeRunning(provider, false);
          upgrades.delete(provider);
        }
      })();

      upgrades.set(provider, upgradePromise);
      return upgradePromise;
    },
  };
};
