import type { ProviderSkill } from "@/types/ide";
import {
  fetchProviderSkills,
  getProviderSkillsSnapshot,
  subscribeToProviderSkills,
} from "./provider-skills";
import { type CatalogQuery, useProviderCatalog } from "./use-provider-catalog";

const EMPTY_SKILLS: ProviderSkill[] = [];
const EMPTY_ERRORS: string[] = [];

/** Discovery stays lazy because a Codex catalog read starts its app-server. */
export const useProviderSkills = (query: CatalogQuery) => {
  const { scope, value, isLoading } = useProviderCatalog(
    query,
    subscribeToProviderSkills,
    getProviderSkillsSnapshot,
  );
  return {
    skills: value?.skills ?? EMPTY_SKILLS,
    errors: value?.errors ?? EMPTY_ERRORS,
    isLoading,
    refresh: () => fetchProviderSkills(query.provider, scope, { force: true }),
  };
};
