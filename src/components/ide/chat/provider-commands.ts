// The provider's command catalog: the Agent commands a provider runs for a
// project on its Host, fetched from that Host and cached briefly. The host
// reads it from the provider's CLI and remembers it longer
// (electron/api/commands/index.js). How a command is typed in the composer
// lives in composer-draft.ts.
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { ProjectScope } from "@/lib/project-resource-cache";
import type { AiProvider, ProviderCommandsResponse } from "@/types/ide";
import { getProviderCapabilities } from "../../../../electron/shared/provider-capabilities.js";

/** Providers whose own commands Dream can run (provider-capabilities.js). */
export const providerSupportsCommands = (provider: AiProvider) =>
  getProviderCapabilities(provider).commands !== null;

type CommandCacheEntry = {
  at: number;
  pending: Promise<ProviderCommandsResponse> | null;
  value: ProviderCommandsResponse | null;
};

const COMMAND_CACHE_TTL_MS = 60_000;
const commandCache = new Map<string, CommandCacheEntry>();
const commandCacheListeners = new Map<string, Set<() => void>>();

// The same path on two Hosts is two projects, with two catalogs.
const cacheKey = (
  provider: AiProvider,
  { hostId, projectPath }: ProjectScope,
) => `${hostId}\0${provider}\0${projectPath}`;

const notify = (key: string) => {
  for (const listener of commandCacheListeners.get(key) ?? []) listener();
};

export const getProviderCommandsSnapshot = (
  provider: AiProvider,
  scope: ProjectScope,
) => commandCache.get(cacheKey(provider, scope)) ?? null;

/** The catalog for `scope`: the project's path on its Host (`projectScope`). */
export const fetchProviderCommands = (
  provider: AiProvider,
  scope: ProjectScope,
  { force = false }: { force?: boolean } = {},
): Promise<ProviderCommandsResponse> => {
  const empty: ProviderCommandsResponse = {
    commands: [],
    errors: [],
    provider,
  };
  if (!providerSupportsCommands(provider)) {
    return Promise.resolve(empty);
  }
  const key = cacheKey(provider, scope);
  const cached = commandCache.get(key);
  if (cached?.pending && !force) {
    return cached.pending;
  }
  if (
    !force &&
    cached?.value &&
    Date.now() - cached.at < COMMAND_CACHE_TTL_MS
  ) {
    return Promise.resolve(cached.value);
  }

  const pending = apiClient
    .commands(
      { force, projectPath: scope.projectPath, provider },
      { hostId: scope.hostId },
    )
    .then(
      (payload): ProviderCommandsResponse => ({
        commands: Array.isArray(payload.commands) ? payload.commands : [],
        errors: Array.isArray(payload.errors) ? payload.errors : [],
        provider,
      }),
      (error): ProviderCommandsResponse => ({
        ...empty,
        errors: [getApiErrorMessage(error, "Reading the commands failed.")],
      }),
    )
    .then((value) => {
      // A forced read that started later supersedes this one.
      if (commandCache.get(key)?.pending === pending) {
        commandCache.set(key, { at: Date.now(), pending: null, value });
        notify(key);
      }
      return value;
    });
  commandCache.set(key, {
    at: cached?.at ?? 0,
    pending,
    value: cached?.value ?? null,
  });
  notify(key);
  return pending;
};

export const subscribeToProviderCommands = (
  provider: AiProvider,
  scope: ProjectScope,
  listener: () => void,
  active: boolean,
) => {
  const key = cacheKey(provider, scope);
  const listeners = commandCacheListeners.get(key) ?? new Set<() => void>();
  commandCacheListeners.set(key, listeners);
  listeners.add(listener);
  if (active) void fetchProviderCommands(provider, scope);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) commandCacheListeners.delete(key);
  };
};
