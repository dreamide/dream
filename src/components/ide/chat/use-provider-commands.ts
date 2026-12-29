import type { AgentCommand } from "@/types/ide";
import {
  getProviderCommandsSnapshot,
  subscribeToProviderCommands,
} from "./provider-commands";
import { type CatalogQuery, useProviderCatalog } from "./use-provider-catalog";

const EMPTY_COMMANDS: AgentCommand[] = [];

/** Read only once the draft starts with `/`: a read can start the CLI. */
export const useProviderCommands = (query: CatalogQuery) => {
  const { value, isLoading } = useProviderCatalog(
    query,
    subscribeToProviderCommands,
    getProviderCommandsSnapshot,
  );
  return {
    commands: value?.commands ?? EMPTY_COMMANDS,
    isLoading,
  };
};
