import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { AiProvider, ProviderSkillsResponse } from "@/types/ide";
import { getProviderCapabilities } from "../../../../electron/shared/provider-capabilities.js";
import { createProviderCatalog } from "./provider-catalog";

/** Providers whose CLIs load Agent Skills (see provider-capabilities.js). */
export const providerSupportsSkills = (provider: AiProvider) =>
  getProviderCapabilities(provider).skills !== null;

const skills = createProviderCatalog<ProviderSkillsResponse>(
  30_000,
  async (provider, scope, force) => {
    const empty: ProviderSkillsResponse = { errors: [], provider, skills: [] };
    if (!providerSupportsSkills(provider)) return empty;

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
  },
);

export const fetchProviderSkills = skills.read;
export const getProviderSkillsSnapshot = skills.snapshot;
export const subscribeToProviderSkills = skills.subscribe;
