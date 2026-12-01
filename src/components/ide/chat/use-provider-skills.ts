import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { AiProvider, ProviderSkill } from "@/types/ide";
import {
  fetchProviderSkills,
  getProviderSkillsSnapshot,
  subscribeToProviderSkills,
} from "./provider-skills";

const EMPTY_SKILLS: ProviderSkill[] = [];
const EMPTY_ERRORS: string[] = [];

/** Discovery stays lazy because a Codex catalog read starts its app-server. */
export const useProviderSkills = ({
  enabled,
  hostId,
  projectPath,
  provider,
}: {
  enabled: boolean;
  hostId: string;
  projectPath: string;
  provider: AiProvider;
}) => {
  const scope = useMemo(() => ({ hostId, projectPath }), [hostId, projectPath]);
  const subscribe = useCallback(
    (listener: () => void) =>
      subscribeToProviderSkills(provider, scope, listener, enabled),
    [enabled, provider, scope],
  );
  const read = useCallback(
    () => getProviderSkillsSnapshot(provider, scope),
    [provider, scope],
  );
  const snapshot = useSyncExternalStore(subscribe, read, read);
  return {
    skills: snapshot?.value?.skills ?? EMPTY_SKILLS,
    errors: snapshot?.value?.errors ?? EMPTY_ERRORS,
    isLoading: Boolean(snapshot?.pending),
    refresh: () => fetchProviderSkills(provider, scope, { force: true }),
  };
};
