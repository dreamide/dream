import { useCallback, useMemo, useSyncExternalStore } from "react";
import type { AgentCommand, AiProvider } from "@/types/ide";
import {
  getProviderCommandsSnapshot,
  subscribeToProviderCommands,
} from "./provider-commands";

const EMPTY_COMMANDS: AgentCommand[] = [];

/** Read only once the draft starts with `/`: a read can start the CLI. */
export const useProviderCommands = ({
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
      subscribeToProviderCommands(provider, scope, listener, enabled),
    [enabled, provider, scope],
  );
  const read = useCallback(
    () => getProviderCommandsSnapshot(provider, scope),
    [provider, scope],
  );
  const snapshot = useSyncExternalStore(subscribe, read, read);
  return {
    commands: snapshot?.value?.commands ?? EMPTY_COMMANDS,
    isLoading: Boolean(snapshot?.pending),
  };
};
