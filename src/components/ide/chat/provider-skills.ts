import { apiClient, getApiErrorMessage } from "@/lib/api-client";
// The provider's skill catalog: which skills a provider can load for a
// project on its Host, fetched from that Host and cached briefly. How skills
// are mentioned in the composer's text lives in composer-draft.ts.
import type { ProjectScope } from "@/lib/project-resource-cache";
import type { AiProvider, ProviderSkillsResponse } from "@/types/ide";
import { getProviderCapabilities } from "../../../../electron/shared/provider-capabilities.js";

/** Providers whose CLIs load Agent Skills (see provider-capabilities.js). */
export const providerSupportsSkills = (provider: AiProvider) =>
  getProviderCapabilities(provider).skills !== null;

type SkillCacheEntry = {
  at: number;
  pending: Promise<ProviderSkillsResponse> | null;
  value: ProviderSkillsResponse | null;
};

const SKILL_CACHE_TTL_MS = 30_000;
const MAX_SKILL_CACHE_ENTRIES = 64;
const skillCache = new Map<string, SkillCacheEntry>();
const skillCacheListeners = new Map<string, Set<() => void>>();

// The same path on two Hosts is two projects, with two catalogs.
const cacheKey = (
  provider: AiProvider,
  { hostId, projectPath }: ProjectScope,
) => `${hostId}\0${provider}\0${projectPath}`;

const notifySkillCacheListeners = (key: string) => {
  for (const listener of skillCacheListeners.get(key) ?? []) listener();
};

export const subscribeToProviderSkills = (
  provider: AiProvider,
  scope: ProjectScope,
  listener: () => void,
  active: boolean,
) => {
  const key = cacheKey(provider, scope);
  const listeners = skillCacheListeners.get(key) ?? new Set<() => void>();
  skillCacheListeners.set(key, listeners);
  const observe = () => {
    if (active && !skillCache.has(key))
      void fetchProviderSkills(provider, scope);
    listener();
  };
  listeners.add(observe);
  if (active) void fetchProviderSkills(provider, scope);
  return () => {
    listeners.delete(observe);
    if (!listeners.size) skillCacheListeners.delete(key);
    pruneSkillCache();
  };
};

const pruneSkillCache = () => {
  if (skillCache.size <= MAX_SKILL_CACHE_ENTRIES) return;
  for (const [key, entry] of skillCache) {
    if (skillCache.size <= MAX_SKILL_CACHE_ENTRIES) break;
    if (!entry.pending && !skillCacheListeners.has(key)) skillCache.delete(key);
  }
};

export const getProviderSkillsSnapshot = (
  provider: AiProvider,
  scope: ProjectScope,
) => skillCache.get(cacheKey(provider, scope)) ?? null;

/** The catalog for `scope`: the project's path on its Host (`projectScope`). */
export const fetchProviderSkills = async (
  provider: AiProvider,
  scope: ProjectScope,
  { force = false }: { force?: boolean } = {},
): Promise<ProviderSkillsResponse> => {
  const empty: ProviderSkillsResponse = { errors: [], provider, skills: [] };
  if (!providerSupportsSkills(provider)) {
    return empty;
  }

  const key = cacheKey(provider, scope);
  const cached = skillCache.get(key);
  if (cached?.pending && !force) {
    return cached.pending;
  }
  if (!force && cached?.value && Date.now() - cached.at < SKILL_CACHE_TTL_MS) {
    return cached.value;
  }

  const pending = (async () => {
    try {
      const payload = await apiClient.skills(
        { force, projectPath: scope.projectPath, provider },
        { hostId: scope.hostId },
      );
      return {
        errors: Array.isArray(payload.errors) ? payload.errors : [],
        provider,
        skills: Array.isArray(payload.skills) ? payload.skills : [],
      };
    } catch (error) {
      return {
        ...empty,
        errors: [
          getApiErrorMessage(error, "Reading the skill catalog failed."),
        ],
      };
    }
  })().then(
    (value): ProviderSkillsResponse | Promise<ProviderSkillsResponse> => {
      // A forced refresh or invalidation supersedes this read. An awaiting
      // Chat submission should also receive the current selection of skills.
      if (skillCache.get(key)?.pending !== pending)
        return fetchProviderSkills(provider, scope);
      skillCache.delete(key);
      skillCache.set(key, { at: Date.now(), pending: null, value });
      pruneSkillCache();
      notifySkillCacheListeners(key);
      return value;
    },
  );

  skillCache.set(key, {
    at: cached?.at ?? 0,
    pending,
    value: cached?.value ?? null,
  });
  notifySkillCacheListeners(key);
  return pending;
};

export const invalidateProviderSkills = (
  hostId: string,
  provider?: AiProvider,
) => {
  const prefix = provider ? `${hostId}\0${provider}\0` : `${hostId}\0`;
  for (const key of [...skillCache.keys()]) {
    if (!key.startsWith(prefix)) continue;
    skillCache.delete(key);
    notifySkillCacheListeners(key);
  }
};
