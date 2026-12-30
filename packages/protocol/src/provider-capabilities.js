// @ts-check
// What each agent provider can do, as data, shared by the renderer (which
// hides features a provider lacks) and the main process (whose provider
// registry is built on it). Adding a provider means adding a row here and
// a record in the Host's provider registry.

/** @typedef {"openai" | "anthropic" | "opencode" | "grok" | "antigravity"} AiProvider */

/**
 * How a `$skill` mention in the user's message reaches the agent.
 * - native: the CLI parses `$name` itself; the message is sent unchanged.
 * - instruction: an instruction to load the skill through the agent's own
 *   skill tool (`verb` it with `toolLabel`) is appended to the message.
 *   `readUserInvocationOnly`: skills the model may not invoke are pointed
 *   at their SKILL.md to read instead.
 * - slash: the prompt is prefixed with `/name`, the agent's slash command
 *   (Antigravity, Grok).
 * @typedef {{ dispatch: "native" }
 *   | { dispatch: "instruction", verb: string, toolLabel: string, readUserInvocationOnly?: boolean }
 *   | { dispatch: "slash" }} SkillDispatchStyle
 */

/**
 * How an Agent command (a message whose first token is `/name`) reaches the
 * agent (command-dispatch.js).
 * - method: Dream maps the command to the app server's own requests (Codex:
 *   `thread/goal/set`, `thread/compact/start`, `review/start`).
 * - prompt: the bare `/name args` is the turn's prompt, with no label,
 *   references or handoff (Grok's ACP prompt).
 * - session-command: the server's command endpoint (OpenCode).
 * - sdk: a raw user message on the Agent SDK's own query, beside the AI SDK
 *   provider that labels every message (Claude).
 * @typedef {"method" | "prompt" | "session-command" | "sdk"} CommandDispatchStyle
 */

/**
 * A setting holding a provider's picked models.
 * @typedef {"openAiSelectedModels" | "anthropicSelectedModels" | "openCodeSelectedModels" | "grokSelectedModels" | "antigravitySelectedModels"} SelectedModelsSetting
 */

/**
 * @typedef {object} ProviderCapabilities
 * @property {string} label
 * @property {SelectedModelsSetting} selectedModelsSetting The setting that
 *   holds the models the user picked for this provider.
 * @property {"claude-code" | null} modelAliases How a picked model id is
 *   normalized: Claude Code's aliases (`opus`, `sonnet[1m]`...) or as is.
 * @property {boolean} mcp Dream-managed MCP servers are passed to the agent.
 * @property {SkillDispatchStyle | null} skills `null` when the CLI loads no skills.
 * @property {{ dispatch: CommandDispatchStyle } | null} commands `null` when
 *   Dream cannot run the CLI's own commands.
 * @property {boolean} usageLimits The provider reports usage limits.
 * @property {boolean} modelSwitchInSession The adapter sets the model on each resumed turn.
 * @property {boolean} nativeFork The adapter can fork from an exact recorded native boundary.
 * @property {boolean} toolsFixedAtSessionStart Tools registered when a native
 *   session starts cannot change when it resumes (Codex's dynamic tools).
 * @property {boolean} images Whether the agent can create images Dream can
 *   show. The agent calls an image tool of its own, so this holds whichever
 *   chat model runs the turn.
 * @property {BrowserToolsMechanism} browserTools How an Agent turn gets
 *   Dream's browser tools (browser-attach.js).
 */

/**
 * How an Agent turn gets Dream's browser tools.
 * - in-process: an MCP server object handed to the adapter (Claude's SDK).
 * - project-url: the browser MCP endpoint with the project in its URL, in the
 *   turn's MCP servers (a per-session MCP config).
 * - shared-url: the endpoint without a project, in the turn's MCP servers,
 *   for an agent process whose MCP config is fixed when it starts (Codex's
 *   app server); each call names its project by the session it carries.
 * - none: no browser tools.
 * @typedef {"in-process" | "project-url" | "shared-url" | "none"} BrowserToolsMechanism
 */

/** @type {AiProvider[]} */
export const PROVIDER_IDS = [
  "openai",
  "anthropic",
  "opencode",
  "grok",
  "antigravity",
];

/** @type {Record<AiProvider, ProviderCapabilities>} */
export const PROVIDER_CAPABILITIES = {
  openai: {
    label: "Codex",
    modelSwitchInSession: true,
    nativeFork: true,
    toolsFixedAtSessionStart: true,
    selectedModelsSetting: "openAiSelectedModels",
    modelAliases: null,
    mcp: true,
    skills: { dispatch: "native" },
    commands: { dispatch: "method" },
    usageLimits: true,
    images: true,
    browserTools: "shared-url",
  },
  anthropic: {
    label: "Claude Code",
    modelSwitchInSession: true,
    nativeFork: true,
    toolsFixedAtSessionStart: false,
    selectedModelsSetting: "anthropicSelectedModels",
    modelAliases: "claude-code",
    mcp: true,
    skills: {
      dispatch: "instruction",
      verb: "invoke",
      toolLabel: "the Skill tool",
      readUserInvocationOnly: true,
    },
    commands: { dispatch: "sdk" },
    usageLimits: true,
    images: false,
    browserTools: "in-process",
  },
  opencode: {
    label: "OpenCode",
    modelSwitchInSession: true,
    nativeFork: false,
    toolsFixedAtSessionStart: false,
    selectedModelsSetting: "openCodeSelectedModels",
    modelAliases: null,
    mcp: true,
    skills: {
      dispatch: "instruction",
      verb: "load",
      toolLabel: "the skill tool",
    },
    commands: { dispatch: "session-command" },
    usageLimits: true,
    images: false,
    browserTools: "project-url",
  },
  grok: {
    label: "Grok Build",
    modelSwitchInSession: false,
    nativeFork: false,
    toolsFixedAtSessionStart: false,
    selectedModelsSetting: "grokSelectedModels",
    modelAliases: null,
    mcp: true,
    // Grok runs a skill typed as `/name`; its skills are those it lists
    // beside its commands (commands/grok-commands.js).
    skills: { dispatch: "slash" },
    commands: { dispatch: "prompt" },
    usageLimits: true,
    images: true,
    browserTools: "project-url",
  },
  antigravity: {
    label: "Antigravity",
    modelSwitchInSession: true,
    nativeFork: false,
    toolsFixedAtSessionStart: false,
    selectedModelsSetting: "antigravitySelectedModels",
    modelAliases: null,
    mcp: false,
    skills: { dispatch: "slash" },
    commands: null,
    usageLimits: true,
    images: true,
    browserTools: "none",
  },
};

/**
 * @param {unknown} value
 * @returns {value is AiProvider}
 */
export const isProviderId = (value) =>
  typeof value === "string" &&
  /** @type {readonly string[]} */ (PROVIDER_IDS).includes(value);

/**
 * @param {AiProvider} provider
 * @returns {ProviderCapabilities}
 */
export const getProviderCapabilities = (provider) => {
  const capabilities = PROVIDER_CAPABILITIES[provider];
  if (!capabilities) {
    throw new Error(`Unknown agent provider: ${String(provider)}`);
  }
  return capabilities;
};
