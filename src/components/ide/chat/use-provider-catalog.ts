import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { ProjectScope } from "@/lib/project-resource-cache";
import type { AiProvider } from "@/types/ide";
import type { createProviderCatalog } from "./provider-catalog";

export type CatalogQuery = ProjectScope & {
  provider: AiProvider;
  enabled: boolean;
};

// A disabled composer can observe cached values without starting the CLI.
export function useProviderCatalog<Value>(
  { hostId, projectPath, provider, enabled }: CatalogQuery,
  subscribe: ReturnType<typeof createProviderCatalog<Value>>["subscribe"],
  snapshot: ReturnType<typeof createProviderCatalog<Value>>["snapshot"],
) {
  const scope = useMemo(() => ({ hostId, projectPath }), [hostId, projectPath]);
  const watch = useCallback(
    (listener: () => void) => subscribe(provider, scope, listener, enabled),
    [subscribe, provider, scope, enabled],
  );
  const read = useCallback(
    () => snapshot(provider, scope),
    [snapshot, provider, scope],
  );
  const entry = useSyncExternalStore(watch, read, read);
  return { scope, value: entry?.value, isLoading: Boolean(entry?.pending) };
}
