import { promises as fs } from "node:fs";
import { z } from "zod";
import { grantOf } from "../host/auth/grants.js";
import { readBotContext } from "../host/bot-context.js";
import { capBotPermission } from "../host/bots.js";
import { restoreChatFolder } from "../host/chat-folders.js";
import { orchestrationToolSet } from "../shared/agent-turn-contract.js";
import { HOST_ROUTES } from "../shared/host-routes.js";
import { attachBrowser } from "./chat/browser-attach.js";
import {
  commandSessionError,
  resolveCommandDispatch,
} from "./chat/command-dispatch.js";
import { startProviderSession } from "./chat/provider-session.js";
import { createRunConfig } from "./chat/run-config.js";
import {
  chatQueueControlSchema,
  chatQueueRequestSchema,
  chatRequestBodySchema,
  chatSubmitRequestSchema,
  chatTitleRequestBodySchema,
  formatProjectReferencesForPrompt,
} from "./chat/schema.js";
import {
  applySkillDispatchToMessages,
  resolveSkillDispatch,
} from "./chat/skill-dispatch.js";
import { generateChatTitle } from "./chat/title.js";
import { executeAgentTurn } from "./chat/turn-execution.js";
import {
  createTurnRegistry,
  TurnInProgressError,
} from "./chat/turn-registry.js";
import { prepareTurnTranscript } from "./chat/turn-transcript.js";
import {
  captureTurnCheckpoint,
  finalizeCheckpoint,
} from "./checkpoints/service.js";
import { getProvider } from "./providers/registry.js";
import { handleJsonRoute, RouteError } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

export const chatStopRequestSchema = z.object({ chatId: z.string().min(1) });

const getContinuationCheckpointId = (lastMessage) => {
  const metadata = lastMessage?.metadata;
  const checkpointId =
    metadata && typeof metadata === "object" ? metadata.checkpointId : null;
  return typeof checkpointId === "string" && checkpointId ? checkpointId : null;
};

const resolveTurnCheckpointId = async ({
  chatId,
  checkpointsEnabled,
  messages,
  projectPath,
  signal,
}) => {
  if (!checkpointsEnabled || !chatId) {
    return null;
  }

  const lastMessage = messages.at(-1);
  if (lastMessage?.role !== "user") {
    return getContinuationCheckpointId(lastMessage);
  }

  // How long, and until what, the turn waits is the service's.
  return captureTurnCheckpoint({ chatId, projectPath, signal });
};

const validateProjectPath = async (projectPath) => {
  try {
    // A standalone chat's folder is Dream's own: made again when missing.
    await restoreChatFolder(projectPath);
    const projectStats = await fs.stat(projectPath);
    return projectStats.isDirectory()
      ? null
      : { message: "projectPath must point to a directory.", status: 400 };
  } catch {
    return { message: "Project path does not exist.", status: 400 };
  }
};

/**
 * `request` with the permission ceiling of the caller's Grant
 * (host/auth/grants.js), which run configuration caps its mode by. The
 * schemas drop a `grantCeiling` a client sent.
 * @param {import("hono").Context} c
 * @param {Record<string, any>} request
 */
const withCeiling = (c, request) => {
  const { ceiling } = grantOf(c.get("principal") ?? null);
  return ceiling ? { ...request, grantCeiling: ceiling } : request;
};

/**
 * @param {import("hono").Hono} app
 * @param {{
 *   catalog?: ReturnType<typeof import("../host/catalog.js").createHostCatalog>,
 *   turns?: ReturnType<typeof createTurnRegistry>,
 *   scheduler?: ReturnType<typeof import("./chat/run-scheduler.js").createRunScheduler>,
 *   hostSettings?: ReturnType<typeof import("../host/host-settings.js").createHostSettings> | null,
 * }} [options]
 *   `catalog`: where a turn's transcript is saved as it runs (none in route
 *   tests). `turns`: the host's running turns.
 */
export const registerChatRoutes = (
  app,
  {
    catalog = null,
    turns = createTurnRegistry(),
    scheduler = null,
    hostSettings = null,
  } = {},
) => {
  const runConfig = createRunConfig({ catalog, hostSettings });
  if (scheduler) {
    registerRoute(app, HOST_ROUTES.submitChat, (c) =>
      handleJsonRoute(c, chatSubmitRequestSchema, (data) =>
        scheduler.submit(withCeiling(c, data)),
      ),
    );
    registerRoute(app, HOST_ROUTES.chatQueue, (c) =>
      handleJsonRoute(c, chatQueueRequestSchema, ({ chatId }) =>
        scheduler.list(chatId),
      ),
    );
    registerRoute(app, HOST_ROUTES.controlChatQueue, (c) =>
      handleJsonRoute(c, chatQueueControlSchema, (data) =>
        scheduler.control(data),
      ),
    );
  }
  // A running turn's stream, for a client that reconnects (the AI SDK's
  // resumable stream): from its start, or from `from` for a client that
  // holds the bytes before it (`turn` names which turn); 204 when none runs.
  registerRoute(app, HOST_ROUTES.chatStream, (c) => {
    const from = Number(c.req.query("from"));
    const resumed = turns.resume(c.req.param("chatId"), {
      from: Number.isSafeInteger(from) ? from : null,
      turnId: c.req.query("turn") ?? null,
    });
    return resumed ?? c.body(null, 204);
  });

  // The only way a turn ends early: a dropped request does not stop it.
  registerRoute(app, HOST_ROUTES.stopChatTurn, (c) =>
    handleJsonRoute(c, chatStopRequestSchema, async ({ chatId }) => {
      if (scheduler) {
        await scheduler.control({ chatId, action: "stop" });
        return { stopped: true };
      }
      return { stopped: turns.stop(chatId) };
    }),
  );

  registerRoute(app, HOST_ROUTES.chatTitle, (c) =>
    handleJsonRoute(
      c,
      chatTitleRequestBodySchema,
      async ({ fallbackModel, projectPath, promptText, provider }) => {
        const projectPathError = await validateProjectPath(projectPath);
        if (projectPathError) {
          throw new RouteError(
            projectPathError.message,
            projectPathError.status,
          );
        }

        const readyError = await getProvider(provider).checkReady();
        if (readyError) {
          throw new RouteError(readyError.message, readyError.status);
        }

        return {
          title: await generateChatTitle({
            fallbackModel,
            projectPath,
            promptText,
            provider,
          }),
        };
      },
      { errorMessage: "Chat title generation failed.", errorStatus: 500 },
    ),
  );

  registerRoute(app, HOST_ROUTES.chatTurn, async (c) => {
    let rawBody;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.text("Invalid JSON payload.", 400);
    }

    const parsed = chatRequestBodySchema.safeParse(rawBody);
    if (!parsed.success) {
      return c.text(parsed.error.message, 400);
    }

    const resolvedChatId = parsed.data.chatId ?? parsed.data.threadId;
    // A Bot's turns go through the run queue, which gives them its tools.
    if (
      await botOfRequest(catalog, {
        chatId: resolvedChatId,
        projectId: parsed.data.projectId,
      })
    )
      return c.text("A bot's chats are sent through its run queue.", 409);
    const request = withCeiling(c, parsed.data);
    const run = (signal) =>
      executeChatRequest(request, { catalog, runConfig, signal });
    if (!resolvedChatId) return run(c.req.raw.signal);
    try {
      return await turns.start({ chatId: resolvedChatId, run });
    } catch (error) {
      if (error instanceof TurnInProgressError)
        return c.text(error.message, 409);
      throw error;
    }
  });
};

/**
 * The Bot whose project a request's turn runs in, or null, found as its
 * folder is (`resolveProjectPath`): by its chat when that exists, else by
 * its project.
 * @param {any} catalog
 * @param {{ chatId?: unknown, projectId?: unknown }} ids
 */
const botOfRequest = async (catalog, { chatId, projectId }) => {
  if (!catalog?.getBotByChat) return null;
  const chat = typeof chatId === "string" ? chatId.trim() : "";
  if (chat && (await catalog.getChat(chat))) return catalog.getBotByChat(chat);
  const project = typeof projectId === "string" ? projectId.trim() : "";
  return project ? catalog.getBotByProject(project) : null;
};

/**
 * Runs one chat request. `requestSaved`: the request's messages are already
 * in the catalog as they are (a Chat run saved its submission), so the turn
 * saves only the message it writes. A Bot run (`botRun` on the request,
 * which only the Host's bot scheduler writes) is given its Bot's context
 * even when its session already has it. What the request leaves out is
 * filled in by `runConfig` (chat/run-config.js).
 */
export async function executeChatRequest(
  request,
  {
    catalog,
    signal,
    onChunk,
    orchestration,
    requestSaved = false,
    runConfig = createRunConfig({ catalog }),
  },
) {
  const data = await runConfig.resolve(request);
  const configuredMcpServers = await runConfig.mcpServers(data);
  const {
    chatId,
    checkpointsEnabled,
    messages,
    model,
    modelLabel,
    modelSpeed,
    modelSpeedLabel,
    projectReferences,
    projectPath,
    projectId,
    permissionMode: requestedPermissionMode,
    provider: providerId,
    reasoningEffort,
    reasoningLabel,
    threadId,
  } = data;
  const mcpServers = [
    ...configuredMcpServers,
    ...(orchestration?.mcpServers ?? []),
  ];
  const provider = getProvider(providerId);
  const resolvedChatId = chatId ?? threadId;
  const resolvedProjectPath =
    (catalog
      ? await catalog.resolveProjectPath({
          chatId: resolvedChatId,
          projectId,
        })
      : null) ?? projectPath;

  // A Bot's turns never act beyond its permission limit, whatever the
  // chat asks for.
  const bot = await botOfRequest(catalog, {
    chatId: resolvedChatId,
    projectId,
  });
  const permissionMode = bot
    ? capBotPermission(requestedPermissionMode, bot.permissionLimit)
    : requestedPermissionMode;
  // A Bot run whose chat no longer belongs to its Bot would run uncapped,
  // or under another Bot's limit, in another home.
  if (data.botRun && data.botRun.botId !== bot?.id) {
    return new Response("This run's chat no longer belongs to its bot.", {
      status: 409,
    });
  }

  const projectPathError = await validateProjectPath(resolvedProjectPath);
  if (projectPathError) {
    return new Response(projectPathError.message, {
      status: projectPathError.status,
    });
  }

  const readyError = await provider.checkReady();
  if (readyError) {
    return new Response(readyError.message, { status: readyError.status });
  }

  const startedAt = new Date().toISOString();
  const responseMessageMetadata = {
    createdAt: startedAt,
    startedAt,
    model,
    modelLabel: modelLabel ?? model,
    modelSpeed,
    ...(modelSpeedLabel ? { modelSpeedLabel } : {}),
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(reasoningLabel ? { reasoningLabel } : {}),
  };
  // Read once for the session check and the turn's saves and fingerprint.
  const transcript = prepareTurnTranscript(messages, { saved: requestSaved });
  // What the turn starts from on the provider's side. The request's own
  // `remoteConversation*` fields are ignored: the host keeps the session.
  const providerSession = await startProviderSession({
    catalog,
    chatId: resolvedChatId,
    provider,
    messages,
    transcript,
    projectPath: resolvedProjectPath,
    model,
    modelSpeed,
    permissionMode,
    mcpServers,
    toolSet: orchestration?.tools
      ? orchestrationToolSet(Object.keys(orchestration.tools))
      : null,
    signal,
  });
  // A message that is an Agent command (`/name args`, command-dispatch.js)
  // is run by the agent itself, in its own session: refused before the turn
  // starts (and its checkpoint is taken) when the session is gone. A Bot
  // run's instruction is never one: it goes as text, with the run notice.
  const agentCommand = data.botRun
    ? null
    : await resolveCommandDispatch({
        messages,
        projectPath: resolvedProjectPath,
        provider: providerId,
      });
  const sessionError =
    agentCommand &&
    commandSessionError({
      messages,
      resumed: Boolean(providerSession.resumeSessionId),
    });
  if (sessionError) {
    return new Response(sessionError.message, { status: 409 });
  }
  const checkpointId = await resolveTurnCheckpointId({
    chatId: resolvedChatId,
    checkpointsEnabled,
    messages,
    projectPath: resolvedProjectPath,
    signal,
  });
  if (checkpointId) {
    responseMessageMetadata.checkpointId = checkpointId;
  }

  // A Bot's turn starts from its instructions and memory when its session
  // may not have them (bot-context.js); the adapter's Turn prompt decides,
  // once it knows whether it resumed. An Agent command runs in the agent's
  // own session and carries none.
  const sessionContext =
    bot && !agentCommand
      ? providerSession.offerBotContext(
          await readBotContext(resolvedProjectPath, bot, {
            run: data.botRun
              ? data.botRun.delegated
                ? "delegated"
                : "scheduled"
              : null,
          }),
          { always: Boolean(data.botRun) },
        )
      : null;

  // `$skill` mentions in the latest user message become whatever the
  // provider expands natively (see skill-dispatch.js): nothing, an
  // instruction part, or a slash prefix on the prompt. A message that is an
  // Agent command is not read for skills.
  const skillDispatch = agentCommand
    ? null
    : await resolveSkillDispatch({
        mcpServers,
        messages,
        projectPath: resolvedProjectPath,
        provider: providerId,
      });

  const runTurn = async (abortSignal) => {
    // The turn's browser tools, by the Provider's mechanism (browser-attach.js):
    // ended once the turn settles, however it ends.
    const browser = attachBrowser({
      mechanism: provider.browserTools,
      mcpServers,
      projectId,
    });
    const streamTurn = () =>
      provider.stream({
        orchestrationTools: orchestration?.tools,
        abortSignal,
        browserMcpServer: browser.inProcessServer,
        chatId: resolvedChatId,
        mcpServers: browser.mcpServers,
        messages: applySkillDispatchToMessages(messages, skillDispatch),
        model,
        modelSpeed,
        permissionMode,
        projectPath: resolvedProjectPath,
        projectReferencesPrompt:
          formatProjectReferencesForPrompt(projectReferences) || null,
        reasoningEffort,
        resumeSessionId: providerSession.resumeSessionId,
        sessionContext,
        sessionHandoff: providerSession.handoff,
        responseMessageMetadata,
        skillSlashCommand: skillDispatch?.slashCommand,
        agentCommand,
      });
    return executeAgentTurn(
      {
        catalog,
        chatId: resolvedChatId,
        requestMessages: messages,
        transcript,
        providerSession,
        onChunk,
        onSessionId: browser.session,
        finalize: async () => {
          browser.end();
          if (checkpointId)
            await finalizeCheckpoint({
              chatId: resolvedChatId,
              checkpointId,
              projectPath: resolvedProjectPath,
            });
        },
      },
      streamTurn,
    );
  };

  return runTurn(signal);
}
