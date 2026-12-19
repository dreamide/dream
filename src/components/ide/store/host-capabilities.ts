// What each Host said it can do when its catalog was last accepted here
// (@dream/protocol/host-protocol.js lists the capabilities). A Host not yet
// accepted has none.

/** The capability of a Host with the Hub API, which titles its own chats. */
export const HUB_API_CAPABILITY = "hub-api";

/** The capability of a Host that keeps its own run settings and MCP servers. */
export const HOST_SETTINGS_CAPABILITY = "host-settings";

const capabilitiesByHost = new Map<string, ReadonlySet<string>>();

/** Records what `hostId`'s accepted catalog says it can do. */
export const rememberHostCapabilities = (
  hostId: string,
  capabilities: readonly string[] | undefined,
) => {
  capabilitiesByHost.set(hostId, new Set(capabilities ?? []));
};

/** Whether `hostId` said it has `capability`. */
export const hostHasCapability = (hostId: string, capability: string) =>
  capabilitiesByHost.get(hostId)?.has(capability) ?? false;

/** Drops remembered capabilities for a removed or merged Host. */
export const forgetHostCapabilities = (hostId: string) => {
  capabilitiesByHost.delete(hostId);
};
