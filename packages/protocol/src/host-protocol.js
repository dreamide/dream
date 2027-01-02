// What a client checks before talking to a host. The app version only names
// the folder a host runtime is installed in; compatibility is this integer
// plus the capabilities. Bump the version for a change an older client or
// host cannot handle; add a capability for one it can simply ignore. The
// Protocol lock (packages/protocol/protocol-lock.json) holds both, and
// `pnpm protocol:lock` asks for one or the other before recording a change.
//
// Pure (no Node built-ins): the renderer checks a host descriptor against it
// too, through @dream/protocol/host-verification.js.

export const HOST_PROTOCOL_VERSION = 6;

/**
 * `host-socket`: the multiplexed host socket.
 * `host-identity`: host-info and the catalog name the host's persistent
 * identity (`hostId`, `fingerprint`); older hosts do not.
 * `terminal-discovery`: a fresh client can discover surviving terminals.
 * `project-kinds`: Project kinds are open (@dream/protocol/project-kinds.js); the
 * catalog and the host socket's ticket take the kinds a client shows,
 * Projects and chats keep App data, and a kind is fixed at creation.
 * `host-settings`: the Host keeps run defaults and MCP servers
 * (@dream/protocol/host-settings.js), and a submitted run may leave them out.
 * `hub-api`: the Hub API's Operations under `/api/v1` (api/hub/), and the
 * Host titles its chats, touches them at a turn's end and removes a
 * removed chat's checkpoints itself.
 * `mcp-revision`: the Host can reject stale MCP server edits.
 * `host-setting-overrides`: reads identify explicitly stored settings and
 * updates may clear those overrides independently of MCP servers.
 * `plan-usage`: usage reads can skip local session statistics.
 * `force-usage-refresh`: explicit usage reads can bypass the Host caches.
 * `chat-prompts`: instructions saved per conversation and queued turn.
 * `html-render`: Codex can publish inline documents for a chat.
 * `image-collections`: the Host saves the images created in a Project of kind
 * `dream.image` into its folder, and can list a Project's files newest first.
 * `delete-collection-image`: the Host can delete one image in a collection.
 * `image-edits`: the Host reads the image a message edits
 * (@dream/protocol/image-edits.js) and keeps what each image was made from.
 * `schedules`: the Host keeps a Bot's schedules, starts their chats at their
 * times, and remembers which of those chats nobody has opened yet.
 * `schedule-titles`: each schedule keeps a user-chosen title in addition to
 * its prompt.
 * `host-controls`: paired devices can inspect workload and discover which
 * lifecycle actions the Host's launcher supports.
 */
export const HOST_CAPABILITIES = Object.freeze([
  "host-socket",
  "host-identity",
  "terminal-discovery",
  "project-kinds",
  "host-settings",
  "hub-api",
  "host-setting-overrides",
  "mcp-revision",
  "plan-usage",
  "force-usage-refresh",
  "html-render",
  "chat-prompts",
  "image-collections",
  "delete-collection-image",
  "image-edits",
  "schedules",
  "schedule-titles",
  "host-controls",
]);

/** The host protocol versions this app can talk to, as a client. */
export const SUPPORTED_HOST_PROTOCOLS = Object.freeze({
  min: HOST_PROTOCOL_VERSION,
  max: HOST_PROTOCOL_VERSION,
});
