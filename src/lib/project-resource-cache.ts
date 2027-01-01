/**
 * Project resources: what a client reads about one project on one host
 * (its git status, branches, worktrees, log, pull request context, file
 * list), held in one cache that owns their keys, sharing and freshness.
 *
 * Freshness comes from outside: `getVersion(scope, group)` is the
 * project's current version of a group of resources (the store's refresh
 * keys), and an entry fetched at an older version is stale. When a
 * version moves, `invalidate` tells the entries in that group; those with
 * a subscriber that is showing them (`active`) are fetched again at once,
 * the rest when one of their subscribers next becomes active.
 *
 * Reads share: a read at a version joins one already under way at that
 * version, and a read that another entry can answer (a summary from a full
 * status, a short file list from a longer one) is taken from it.
 *
 * Pure: the loader and the version source are passed in, so it runs with a
 * fake Route client in tests.
 */

/** Which project a resource belongs to: one path on one host. */
export interface ProjectScope {
  projectPath: string;
}

export const projectScope = (project: { path: string }): ProjectScope => ({
  projectPath: project.path,
});

/** Resources a version covers, invalidated together. */
export type ResourceGroup = "files" | "git";

export type ResourceParams = Record<string, boolean | number | string>;

export interface ResourceKey<Kind extends string = string>
  extends ProjectScope {
  kind: Kind;
  params?: ResourceParams;
}

// Methods, not function properties, so a spec for one kind's data is a
// spec of the cache's (unknown) data.
export interface ResourceSpec<Data = unknown> {
  group: ResourceGroup;
  load(key: ResourceKey): Promise<Data>;
  /**
   * Whether data read with `have` answers a read for `want`, and how:
   * `serve` turns it into the answer.
   */
  serves?(have: ResourceParams, want: ResourceParams): boolean;
  serve?(data: Data, want: ResourceParams): Data;
  /**
   * An answer younger than this stays fresh when its version moves. For
   * resources a version bump rarely changes (pull request context).
   */
  minAgeMs?: number;
  /**
   * At most this many loads of this kind run at once; the rest wait their
   * turn, first come first served. For resources a panel may ask for in
   * bulk (a diff per file) that each cost the host a process.
   */
  maxConcurrentLoads?: number;
}

export interface ResourceSnapshot<Data = unknown> {
  data: Data | undefined;
  error: unknown;
  /** Fetched at the current version (or young enough, see `minAgeMs`). */
  fresh: boolean;
  loading: boolean;
  /** The version the data or error was read at; null before any read. */
  version: number | null;
}

interface Entry {
  activeCount: number;
  data: unknown;
  error: unknown;
  fetchedAt: number;
  id: string;
  key: ResourceKey;
  listeners: Set<() => void>;
  /** The read under way and the version it was started at. */
  pending: { promise: Promise<unknown>; version: number } | null;
  snapshot: ResourceSnapshot;
  version: number | null;
}

const EMPTY_PARAMS: ResourceParams = {};

const scopeId = ({ projectPath }: ProjectScope) => projectPath.trim();

const entryId = (key: ResourceKey) =>
  `${scopeId(key)}\0${key.kind}\0${JSON.stringify(
    Object.entries(key.params ?? EMPTY_PARAMS).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
  )}`;

const MAX_IDLE_ENTRIES = 128;

export const createProjectResourceCache = <Kind extends string>({
  getVersion,
  now = Date.now,
  specs,
}: {
  getVersion: (scope: ProjectScope, group: ResourceGroup) => number;
  now?: () => number;
  specs: Record<Kind, ResourceSpec>;
}) => {
  const entries = new Map<string, Entry>();
  const entriesByScope = new Map<string, Map<string, Entry>>();
  const entryAccessOrder = new Map<string, number>();
  let accessClock = 0;
  /** Per kind with a limit: loads running, and loads waiting to start. */
  const lanes = new Map<string, { running: number; waiting: (() => void)[] }>();

  const specOf = (key: ResourceKey): ResourceSpec => specs[key.kind as Kind];

  const deleteEntry = (entry: Entry) => {
    entries.delete(entry.id);
    entryAccessOrder.delete(entry.id);
    const sId = scopeId(entry.key);
    const bucket = entriesByScope.get(sId);
    if (bucket) {
      bucket.delete(entry.id);
      if (bucket.size === 0) entriesByScope.delete(sId);
    }
  };

  const touchEntry = (entry: Entry) => {
    entryAccessOrder.set(entry.id, ++accessClock);
  };

  const evictIdleEntries = () => {
    let idleCount = 0;
    for (const entry of entries.values()) {
      if (entry.listeners.size === 0 && entry.pending === null) {
        idleCount += 1;
      }
    }
    if (idleCount <= MAX_IDLE_ENTRIES) return;
    const candidates: Entry[] = [];
    for (const entry of entries.values()) {
      if (entry.listeners.size === 0 && entry.pending === null) {
        candidates.push(entry);
      }
    }
    candidates.sort(
      (a, b) =>
        (entryAccessOrder.get(a.id) ?? 0) - (entryAccessOrder.get(b.id) ?? 0),
    );
    const excess = candidates.length - MAX_IDLE_ENTRIES;
    for (let i = 0; i < excess; i += 1) {
      deleteEntry(candidates[i]);
    }
  };

  /** Starts a load now, or when its kind has room (`maxConcurrentLoads`). */
  const load = (key: ResourceKey): Promise<unknown> => {
    const spec = specOf(key);
    const limit = spec.maxConcurrentLoads;
    if (!limit) return spec.load(key);
    let lane = lanes.get(key.kind);
    if (!lane) {
      lane = { running: 0, waiting: [] };
      lanes.set(key.kind, lane);
    }
    const kindLane = lane;
    return new Promise((resolve, reject) => {
      const start = () => {
        kindLane.running += 1;
        spec
          .load(key)
          .then(resolve, reject)
          .finally(() => {
            kindLane.running -= 1;
            kindLane.waiting.shift()?.();
          });
      };
      if (kindLane.running < limit) start();
      else kindLane.waiting.push(start);
    });
  };

  const currentVersion = (key: ResourceKey) =>
    getVersion(key, specOf(key).group);

  const isFresh = (entry: Entry) => {
    if (entry.version === null) return false;
    if (entry.version === currentVersion(entry.key)) return true;
    const { minAgeMs } = specOf(entry.key);
    return minAgeMs !== undefined && now() - entry.fetchedAt < minAgeMs;
  };

  const entryOf = (key: ResourceKey) => {
    const id = entryId(key);
    let entry = entries.get(id);
    if (!entry) {
      entry = {
        activeCount: 0,
        data: undefined,
        error: undefined,
        fetchedAt: 0,
        id,
        key: { ...key, projectPath: key.projectPath.trim() },
        listeners: new Set(),
        pending: null,
        snapshot: {
          data: undefined,
          error: undefined,
          fresh: false,
          loading: false,
          version: null,
        },
        version: null,
      };
      entries.set(id, entry);
      const sId = scopeId(entry.key);
      let bucket = entriesByScope.get(sId);
      if (!bucket) {
        bucket = new Map();
        entriesByScope.set(sId, bucket);
      }
      bucket.set(id, entry);
      touchEntry(entry);
      evictIdleEntries();
    } else {
      touchEntry(entry);
    }
    return entry;
  };

  /**
   * Re-derives the snapshot; tells listeners when it changed, unless
   * `notify` is false (a read during render).
   */
  const publish = (entry: Entry, notify = true) => {
    const next: ResourceSnapshot = {
      data: entry.data,
      error: entry.error,
      fresh: isFresh(entry),
      loading: entry.pending !== null,
      version: entry.version,
    };
    const previous = entry.snapshot;
    if (
      previous.data === next.data &&
      previous.error === next.error &&
      previous.fresh === next.fresh &&
      previous.loading === next.loading &&
      previous.version === next.version
    ) {
      return;
    }
    entry.snapshot = next;
    if (!notify) return;
    for (const listener of entry.listeners) listener();
  };

  /** Another entry, fresh or being read now, that can answer `entry`. */
  const findSource = (entry: Entry, version: number) => {
    const spec = specOf(entry.key);
    if (!spec.serves || !spec.serve) return null;
    const want = entry.key.params ?? EMPTY_PARAMS;
    const bucket = entriesByScope.get(scopeId(entry.key));
    if (!bucket) return null;
    for (const other of bucket.values()) {
      if (
        other === entry ||
        other.key.kind !== entry.key.kind ||
        !spec.serves(other.key.params ?? EMPTY_PARAMS, want)
      ) {
        continue;
      }
      if (other.pending?.version === version) {
        return other.pending.promise.then((data) =>
          spec.serve ? spec.serve(data, want) : data,
        );
      }
      if (
        other.version === version &&
        other.error === undefined &&
        other.data !== undefined &&
        other.pending === null
      ) {
        return Promise.resolve(spec.serve(other.data, want));
      }
    }
    return null;
  };

  const fetchEntry = (entry: Entry, force: boolean): Promise<unknown> => {
    const version = currentVersion(entry.key);
    if (!force && entry.pending?.version === version) {
      return entry.pending.promise;
    }
    const promise = (!force && findSource(entry, version)) || load(entry.key);
    const pending = { promise, version };
    entry.pending = pending;
    publish(entry);
    promise.then(
      (data) => {
        if (entry.pending !== pending) return;
        entry.pending = null;
        entry.data = data;
        entry.error = undefined;
        entry.version = version;
        entry.fetchedAt = now();
        publish(entry);
      },
      (error: unknown) => {
        if (entry.pending !== pending) return;
        entry.pending = null;
        entry.error = error ?? new Error("Request failed.");
        entry.version = version;
        entry.fetchedAt = now();
        publish(entry);
      },
    );
    return promise;
  };

  const cache = {
    /** What is known about `key` now. Stable until it changes. */
    snapshot: (key: ResourceKey): ResourceSnapshot => {
      const entry = entryOf(key);
      // The version may have moved since the last publish; `invalidate`
      // tells the listeners, this only answers.
      publish(entry, false);
      return entry.snapshot;
    },

    /**
     * The data for `key`: fresh data at once, else a read (shared, or
     * served from another entry). `force` reads from the host regardless.
     */
    read: <Data>(key: ResourceKey, { force = false } = {}) => {
      const entry = entryOf(key);
      if (!force && entry.pending === null && isFresh(entry)) {
        return entry.error === undefined
          ? Promise.resolve(entry.data as Data)
          : Promise.reject(entry.error);
      }
      return fetchEntry(entry, force) as Promise<Data>;
    },

    /** Writes data already read elsewhere (e.g. a checkout's answer). */
    set: (key: ResourceKey, data: unknown) => {
      const entry = entryOf(key);
      entry.pending = null;
      entry.data = data;
      entry.error = undefined;
      entry.version = currentVersion(key);
      entry.fetchedAt = now();
      publish(entry);
    },

    /**
     * Follows `key`: `listener` hears every change. An active subscription
     * keeps the data fresh: it reads now if it is not, and again whenever
     * the version moves.
     */
    subscribe: (key: ResourceKey, listener: () => void, active = true) => {
      const entry = entryOf(key);
      entry.listeners.add(listener);
      let isActive = false;
      const setActive = (next: boolean) => {
        if (next === isActive) return;
        isActive = next;
        entry.activeCount += next ? 1 : -1;
        if (next && entry.pending === null && !isFresh(entry)) {
          void fetchEntry(entry, false).catch(() => undefined);
        }
      };
      setActive(active);
      return {
        setActive,
        unsubscribe: () => {
          setActive(false);
          entry.listeners.delete(listener);
          if (entry.listeners.size === 0 && entry.pending === null) {
            touchEntry(entry);
            evictIdleEntries();
          }
        },
      };
    },

    /**
     * The version of `group` for `scope` moved: every entry in it hears so,
     * and those being shown are read again.
     */
    invalidate: (scope: ProjectScope, group: ResourceGroup) => {
      const bucket = entriesByScope.get(scopeId(scope));
      if (!bucket) return;
      for (const entry of bucket.values()) {
        if (specOf(entry.key).group !== group) {
          continue;
        }
        if (entry.activeCount > 0 && !isFresh(entry)) {
          void fetchEntry(entry, false).catch(() => undefined);
        } else {
          publish(entry);
        }
      }
    },

    /**
     * Makes one resource stale whatever its version (something it reports
     * changed without a refresh key moving). Read again at once if shown.
     */
    expire: (key: ResourceKey) => {
      const entry = entries.get(entryId(key));
      if (!entry) return;
      entry.version = entry.version === null ? null : -1;
      entry.fetchedAt = Number.NEGATIVE_INFINITY;
      if (entry.activeCount > 0) {
        // A read already under way may have started before the change.
        void fetchEntry(entry, entry.pending !== null).catch(() => undefined);
      } else {
        entry.pending = null;
        publish(entry);
      }
    },

    /** Expires all or selected kinds on a project, including in-flight reads. */
    expireScope: (scope: ProjectScope, kinds?: readonly Kind[]) => {
      const bucket = entriesByScope.get(scopeId(scope));
      if (!bucket) return;
      for (const entry of bucket.values()) {
        if (!kinds || kinds.includes(entry.key.kind as Kind)) {
          cache.expire(entry.key);
        }
      }
    },

    /** Drops cached entries for a closed or removed project scope. */
    dropScope: (scope: ProjectScope) => {
      const bucket = entriesByScope.get(scopeId(scope));
      if (!bucket) return;
      for (const entry of [...bucket.values()]) {
        if (entry.listeners.size > 0) continue;
        entry.pending = null;
        deleteEntry(entry);
      }
    },

    /**
     * Resolves once every currently active in-flight resource read settles
     * (including follow-up reads started while waiting).
     */
    waitForActive: async ({
      excludeKinds,
    }: {
      excludeKinds?: readonly Kind[];
    } = {}) => {
      const excluded = excludeKinds ? new Set<string>(excludeKinds) : null;
      while (true) {
        const pending: Promise<unknown>[] = [];
        for (const entry of entries.values()) {
          if (
            entry.activeCount > 0 &&
            entry.pending !== null &&
            !excluded?.has(entry.key.kind)
          ) {
            pending.push(entry.pending.promise);
          }
        }
        if (pending.length === 0) return;
        await Promise.allSettled(pending);
      }
    },

    /** Drops everything (tests, sign-out). */
    clear: () => {
      entries.clear();
      entriesByScope.clear();
      entryAccessOrder.clear();
    },
  };
  return cache;
};

export type ProjectResourceCache = ReturnType<
  typeof createProjectResourceCache
>;
