// What a run is configured with when its request leaves something out: the
// request's own value, else its chat's, else its Project's, else its Bot's,
// else the Host settings' (@dream/protocol/host-settings.js). A request from a client
// that sends everything (as every client did before Host settings) runs as
// sent.
//
// A model taken from the chat, the Project or the Host settings is narrowed
// to the models the Host has enabled, as Dream's renderer narrows a chat's
// (src/components/ide/chat/chat-model-selection.ts): a model no longer
// enabled falls back to the first one that is, and a speed or reasoning
// effort that model does not offer to its default. A request's model, and a
// Bot's, are its sender's choice and run as they are.
//
// The model and permissions are settled when a run is submitted and kept
// with it, so a delegated task's limits (host/delegation-store.js) read
// the parent's. MCP servers are settled when it runs, so their secrets
// are never stored with the queued run.

import {
  DEFAULT_HOST_SETTINGS,
  PERMISSION_MODES,
} from "@dream/protocol/host-settings.js";
import {
  getModelReasoningEfforts,
  getModelSpeedTiers,
} from "@dream/protocol/model-options.js";
import {
  DEFAULT_PROVIDER,
  getConnectedProviders,
  getDefaultModelSelection,
  getModelsForProvider,
  getProviderForModel,
  isReasoningEffort,
  normalizeModelIdFor,
  normalizeModelSpeed,
  normalizeProvider,
} from "@dream/protocol/model-selection.js";
import { PROVIDER_CAPABILITIES } from "@dream/protocol/provider-capabilities.js";
import { capByCeiling } from "../../host/auth/grants.js";

/**
 * @typedef {{
 *   provider: string, model: string, modelSpeed: "standard" | "fast",
 *   reasoningEffort: string | null,
 * }} ModelChoice
 */

const nonEmpty = (value) =>
  typeof value === "string" && value.trim().length > 0;

/**
 * `choice` narrowed to the models `settings` enables, as the renderer
 * narrows a chat's (see above); as it is when none is enabled.
 * @param {ModelChoice} choice
 * @param {any} settings
 * @returns {ModelChoice}
 */
export const narrowModelChoice = (choice, settings) => {
  const options = getConnectedProviders(settings).flatMap((provider) =>
    getModelsForProvider(provider, settings).map((id) => ({ id, provider })),
  );
  if (options.length === 0) return choice;
  const provider = normalizeProvider(choice.provider);
  const wanted = normalizeModelIdFor(provider, choice.model);
  const option =
    options.find(
      (candidate) => candidate.provider === provider && candidate.id === wanted,
    ) ?? options[0];
  const speeds = getModelSpeedTiers(option.provider, option.id);
  const modelSpeed = normalizeModelSpeed(choice.modelSpeed);
  const efforts = getModelReasoningEfforts(option.provider, option.id);
  return {
    model: option.id,
    modelSpeed:
      speeds.length > 0 && speeds.includes(modelSpeed)
        ? modelSpeed
        : "standard",
    provider: option.provider,
    reasoningEffort:
      efforts.length === 0
        ? null
        : isReasoningEffort(choice.reasoningEffort) &&
            efforts.includes(choice.reasoningEffort)
          ? choice.reasoningEffort
          : efforts.includes("medium")
            ? "medium"
            : efforts[0],
  };
};

/** A saved choice (a chat's, a Project's, a Bot's), or null when it has no model. */
const savedChoice = (source) =>
  source && nonEmpty(source.model)
    ? {
        model: source.model,
        modelSpeed: normalizeModelSpeed(source.modelSpeed),
        provider: normalizeProvider(source.provider),
        reasoningEffort: isReasoningEffort(source.reasoningEffort)
          ? source.reasoningEffort
          : null,
      }
    : null;

/**
 * The model a run uses: the request's, else the first saved one, narrowed.
 * A Bot's model (which its Project carries) runs as it is. A
 * request that names a Provider, speed or reasoning effort but no model has
 * those applied to the model it resolves to.
 * @param {Record<string, any>} request
 * @param {{ chat?: any, project?: any, bot?: any, settings: any }} context
 * @returns {ModelChoice}
 */
export const resolveModelChoice = (
  request,
  { chat = null, project = null, bot = null, settings },
) => {
  if (nonEmpty(request.model)) {
    return {
      model: request.model,
      modelSpeed: normalizeModelSpeed(request.modelSpeed),
      provider: normalizeProvider(
        request.provider ??
          getProviderForModel(request.model, settings) ??
          chat?.provider ??
          project?.provider ??
          bot?.provider ??
          DEFAULT_PROVIDER,
      ),
      reasoningEffort: isReasoningEffort(request.reasoningEffort)
        ? request.reasoningEffort
        : null,
    };
  }
  const botChoice = savedChoice(bot);
  const saved =
    savedChoice(chat) ??
    savedChoice(project) ??
    botChoice ??
    getDefaultModelSelection(settings);
  // What the request names besides a model.
  const wanted = {
    ...saved,
    ...(request.modelSpeed ? { modelSpeed: request.modelSpeed } : {}),
    ...(request.reasoningEffort !== undefined
      ? { reasoningEffort: request.reasoningEffort }
      : {}),
  };
  if (
    request.provider &&
    normalizeProvider(request.provider) !== saved.provider
  ) {
    // Another Provider than the saved model's: its first enabled model.
    const provider = normalizeProvider(request.provider);
    const model = getModelsForProvider(provider, settings)[0] ?? "";
    return narrowModelChoice({ ...wanted, model, provider }, settings);
  }
  const isBots =
    botChoice !== null &&
    saved.provider === botChoice.provider &&
    saved.model === botChoice.model;
  return isBots ? wanted : narrowModelChoice(wanted, settings);
};

/**
 * `request` with every setting it leaves out filled in (see above), but
 * its MCP servers (`mcpServersFor`).
 * @param {Record<string, any>} request
 * @param {{ chat?: any, project?: any, bot?: any, settings?: any }} context
 */
export const resolveRunRequest = (
  request,
  { chat = null, project = null, bot = null, settings = DEFAULT_HOST_SETTINGS },
) => {
  const choice = resolveModelChoice(request, { bot, chat, project, settings });
  const permissionMode = [
    request.permissionMode,
    chat?.permissionMode,
    settings.defaultPermissionMode,
  ].find((mode) => PERMISSION_MODES.includes(mode));
  return {
    ...request,
    ...choice,
    // A label names the model the client chose; one the Host chose has none.
    ...(nonEmpty(request.model)
      ? {}
      : {
          modelLabel: undefined,
          modelSpeedLabel: undefined,
          reasoningLabel: undefined,
        }),
    checkpointsEnabled:
      typeof request.checkpointsEnabled === "boolean"
        ? request.checkpointsEnabled
        : settings.changeCheckpoints !== false,
    // A run an App token started never asks for more than its Grant's
    // ceiling (host/auth/grants.js); its delegated tasks carry it too.
    permissionMode: capByCeiling(
      permissionMode ?? "full-access",
      request.grantCeiling,
    ),
  };
};

/**
 * The MCP servers a run gets: its request's, else its Bot's, else the
 * Host's. A Provider that is given none (its `mcp` capability) gets none
 * of the Bot's or the Host's.
 * @param {Record<string, any>} request
 * @param {{ bot?: any, hostServers?: any[] }} context
 */
export const resolveRunMcpServers = (
  request,
  { bot = null, hostServers = [] },
) => {
  if (Array.isArray(request.mcpServers)) return request.mcpServers;
  if (!PROVIDER_CAPABILITIES[normalizeProvider(request.provider)]?.mcp)
    return [];
  const botServers = Array.isArray(bot?.mcpServers)
    ? bot.mcpServers.filter((server) => server?.enabled !== false)
    : [];
  return botServers.length > 0 ? botServers : hostServers;
};

/**
 * The run configuration of a Host: `resolve` fills a request in from its
 * chat, Project, Bot and the Host settings; `mcpServers` settles a run's
 * MCP servers. Without `hostSettings` (route tests) the Host settings are
 * the defaults and it has no MCP servers.
 * @param {{
 *   catalog: any,
 *   hostSettings?: { forRun: () => Promise<{ settings: any, mcpServers: any[] }> } | null,
 * }} options
 */
export function createRunConfig({ catalog, hostSettings = null }) {
  const forRun = async () =>
    hostSettings
      ? hostSettings.forRun()
      : { mcpServers: [], settings: DEFAULT_HOST_SETTINGS };

  /** The chat, Project and Bot of a request. */
  const contextOf = async (request) => {
    const chatId = request.chatId ?? request.threadId;
    const chat =
      catalog && typeof chatId === "string"
        ? await catalog.getChat(chatId)
        : null;
    const projectId = chat?.projectId ?? request.projectId;
    const project =
      catalog?.getProject && typeof projectId === "string"
        ? await catalog.getProject(projectId)
        : null;
    const botStore = catalog?.bots;
    const bot =
      botStore?.getBotByProject && typeof projectId === "string"
        ? await botStore.getBotByProject(projectId)
        : null;
    return { bot, chat, project };
  };

  return {
    /** @param {Record<string, any>} request */
    async resolve(request) {
      const [{ settings }, context] = await Promise.all([
        forRun(),
        contextOf(request),
      ]);
      return resolveRunRequest(request, { ...context, settings });
    },

    /** @param {Record<string, any>} request a resolved one */
    async mcpServers(request) {
      if (Array.isArray(request.mcpServers)) return request.mcpServers;
      const [{ mcpServers }, { bot }] = await Promise.all([
        forRun(),
        contextOf(request),
      ]);
      const botStore = catalog?.bots;
      const withSecrets =
        bot && botStore?.getBotWithSecrets
          ? await botStore.getBotWithSecrets(bot.id)
          : null;
      return resolveRunMcpServers(request, {
        bot: withSecrets,
        hostServers: mcpServers,
      });
    },
  };
}
