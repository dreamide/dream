import type { ProjectScope } from "@/lib/project-resource-cache";
import type { AiProvider } from "@/types/ide";

type CatalogEntry<Value> = {
  at: number;
  pending: Promise<Value> | null;
  value: Value | null;
};

type CatalogObserver = {
  listener: () => void;
  refresh: (() => void) | null;
};

const MAX_CATALOG_ENTRIES = 64;
const invalidateCatalogs = new Set<(prefix: string) => void>();

const catalogPrefix = (hostId: string, provider?: AiProvider) =>
  provider ? `${hostId}\0${provider}\0` : `${hostId}\0`;

const catalogKey = (provider: AiProvider, scope: ProjectScope) =>
  catalogPrefix(scope.hostId, provider) + scope.projectPath.trim();

/** Both Composer catalogs depend on skills on the Host that was edited. */
export const invalidateProviderCatalogs = (
  hostId: string,
  provider?: AiProvider,
) => {
  const prefix = catalogPrefix(hostId, provider);
  for (const invalidate of invalidateCatalogs) invalidate(prefix);
};

export function createProviderCatalog<Value>(
  ttlMs: number,
  load: (
    provider: AiProvider,
    scope: ProjectScope,
    force: boolean,
  ) => Promise<Value>,
) {
  const entries = new Map<string, CatalogEntry<Value>>();
  const observersByKey = new Map<string, Set<CatalogObserver>>();

  const notify = (key: string) => {
    for (const { listener } of observersByKey.get(key) ?? []) listener();
  };

  const prune = () => {
    for (const [key, entry] of entries) {
      if (entries.size <= MAX_CATALOG_ENTRIES) break;
      if (!entry.pending && !observersByKey.has(key)) entries.delete(key);
    }
  };

  const read = (
    provider: AiProvider,
    scope: ProjectScope,
    { force = false } = {},
  ): Promise<Value> => {
    const key = catalogKey(provider, scope);
    const cached = entries.get(key);
    if (!force && cached?.pending) return cached.pending;
    if (
      !force &&
      cached &&
      cached.value !== null &&
      Date.now() - cached.at < ttlMs
    ) {
      return Promise.resolve(cached.value);
    }

    const pending = load(provider, scope, force).then((value) => {
      // Callers awaiting a superseded read also need the current catalog.
      if (entries.get(key)?.pending !== pending) return read(provider, scope);
      entries.delete(key);
      entries.set(key, { at: Date.now(), pending: null, value });
      prune();
      notify(key);
      return value;
    });
    entries.set(key, {
      at: cached?.at ?? 0,
      pending,
      value: cached?.value ?? null,
    });
    notify(key);
    return pending;
  };

  invalidateCatalogs.add((prefix) => {
    for (const key of [...entries.keys()]) {
      if (!key.startsWith(prefix)) continue;
      entries.delete(key);
      const active = [...(observersByKey.get(key) ?? [])].find(
        (observer) => observer.refresh,
      );
      if (active?.refresh) active.refresh();
      else notify(key);
    }
  });

  return {
    read,
    snapshot: (provider: AiProvider, scope: ProjectScope) =>
      entries.get(catalogKey(provider, scope)) ?? null,
    subscribe(
      provider: AiProvider,
      scope: ProjectScope,
      listener: () => void,
      active: boolean,
    ) {
      const key = catalogKey(provider, scope);
      const observers = observersByKey.get(key) ?? new Set<CatalogObserver>();
      observersByKey.set(key, observers);
      const observer = {
        listener,
        refresh: active ? () => void read(provider, scope) : null,
      };
      observers.add(observer);
      observer.refresh?.();
      return () => {
        observers.delete(observer);
        if (!observers.size) observersByKey.delete(key);
        prune();
      };
    },
  };
}
