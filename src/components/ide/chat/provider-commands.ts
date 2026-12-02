import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import type { AiProvider, ProviderCommandsResponse } from "@/types/ide";
import { getProviderCapabilities } from "../../../../electron/shared/provider-capabilities.js";
import { createProviderCatalog } from "./provider-catalog";

/** Providers whose own commands Dream can run (provider-capabilities.js). */
export const providerSupportsCommands = (provider: AiProvider) =>
  getProviderCapabilities(provider).commands !== null;

const commands = createProviderCatalog<ProviderCommandsResponse>(
  60_000,
  async (provider, scope, force) => {
    const empty: ProviderCommandsResponse = {
      commands: [],
      errors: [],
      provider,
    };
    if (!providerSupportsCommands(provider)) return empty;

    try {
      const payload = await apiClient.commands(
        { force, projectPath: scope.projectPath, provider },
        { hostId: scope.hostId },
      );
      return {
        commands: Array.isArray(payload.commands) ? payload.commands : [],
        errors: Array.isArray(payload.errors) ? payload.errors : [],
        provider,
      };
    } catch (error) {
      return {
        ...empty,
        errors: [getApiErrorMessage(error, "Reading the commands failed.")],
      };
    }
  },
);

export const fetchProviderCommands = commands.read;
export const getProviderCommandsSnapshot = commands.snapshot;
export const subscribeToProviderCommands = commands.subscribe;
