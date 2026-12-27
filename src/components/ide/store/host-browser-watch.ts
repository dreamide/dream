import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { createHostBrowserRelay } from "@/lib/host-browser-relay";
import { getHostSocketClient } from "@/lib/host-socket";
import type { FollowedStore } from "./host-reach";

export const watchHostBrowser = (store: FollowedStore) => {
  const relay = createHostBrowserRelay({
    describeError: (error) =>
      getApiErrorMessage(error, "The browser tool failed."),
    getProjectIds: () => store.getState().projects.map((project) => project.id),
    runTool: (call) => apiClient.callBrowserTool(call),
    socket: getHostSocketClient(),
  });

  relay.announce();
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.projects !== previous.projects) relay.announce();
  });

  return () => {
    unsubscribe();
    relay.stop();
  };
};
