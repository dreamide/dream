// Capabilities reported by the selected Host in its latest accepted catalog
// (@dream/protocol/host-protocol.js lists the capabilities). A Host not yet
// accepted has none.

/** The capability of a Host with the Hub API, which titles its own chats. */
export const HUB_API_CAPABILITY = "hub-api";

/** The capability of a Host that keeps its own run settings and MCP servers. */
export const HOST_SETTINGS_CAPABILITY = "host-settings";

let accepted = new Set<string>();
export const rememberHostCapabilities = (capabilities?: readonly string[]) => {
  accepted = new Set(capabilities);
};
export const hostHasCapability = (capability: string) =>
  accepted.has(capability);
export const forgetHostCapabilities = () => {
  accepted.clear();
};
