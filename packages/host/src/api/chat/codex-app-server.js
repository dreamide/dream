// The Codex app-server translator: app-server notifications and requests
// become calls on the agent turn. Codex names its own items, so text and
// reasoning parts use item ids and end when their item completes.

import {
  ORCHESTRATION_TOOLS_VERSION,
  orchestrationToolSet,
} from "@dream/protocol/agent-turn-contract.js";
import { HTML_RENDER_TOOL } from "@dream/protocol/html-render.js";
import { getModelContextWindow } from "@dream/protocol/model-options.js";
import { z } from "zod";
import { streamAgentTurn } from "./agent-turn.js";
import { getCodexAppServerClient } from "./codex-app-server-client.js";
import { startCodexCommand } from "./codex-commands.js";
import {
  chooseCodexApprovalDecision,
  getCodexAppApprovalPolicy,
  getCodexAppSandboxMode,
  getCodexAppTurnSandboxPolicy,
  getCodexReasoningEffort,
  getCodexTokenCountUsage,
} from "./codex-common.js";
import { createGoalFollower } from "./codex-goal.js";
import { createNotificationHandler } from "./codex-notifications.js";
import {
  getNonEmptyString,
  getString,
  isRecord,
  parseJsonObject,
} from "./codex-values.js";
import { commandSessionError } from "./command-dispatch.js";
import { htmlRenderSummary } from "./html-render.js";
import { boundForContextWindow, buildTurnPrompt } from "./turn-prompt.js";

const CODEX_PROMPT_FORM = {
  label: "Codex",
  runtimeDescription:
    "You are running through the real Codex CLI with native shell and git access.",
};

export const normalizeCodexUserInputQuestions = (questions) => {
  if (!Array.isArray(questions)) {
    return [];
  }

  return questions.flatMap((question) => {
    if (!isRecord(question)) {
      return [];
    }

    const id = getNonEmptyString(question.id);
    const questionText = getNonEmptyString(question.question);
    if (!id || !questionText) {
      return [];
    }

    const options = Array.isArray(question.options)
      ? question.options.flatMap((option) => {
          if (!isRecord(option)) {
            return [];
          }

          const label = getNonEmptyString(option.label);
          if (!label) {
            return [];
          }

          return [
            {
              description: getString(option.description) ?? "",
              label,
            },
          ];
        })
      : [];

    return [
      {
        header: getString(question.header) ?? "Question",
        id,
        isOther: question.isOther === true,
        isSecret: question.isSecret === true,
        options,
        question: questionText,
      },
    ];
  });
};

const parseQuestionApprovalAnswers = (reason) => {
  const parsed = parseJsonObject(reason);
  return isRecord(parsed?.answers) ? parsed.answers : {};
};

const normalizeQuestionAnswerValues = (value) => {
  if (typeof value === "string") {
    const trimmed = value.trim();
    return trimmed ? [trimmed] : [];
  }

  if (!Array.isArray(value)) {
    return [];
  }

  return value
    .map((item) => (typeof item === "string" ? item.trim() : ""))
    .filter(Boolean);
};

const getQuestionAnswerValues = (answers, question) => {
  for (const key of [question.id, question.question]) {
    const values = normalizeQuestionAnswerValues(answers[key]);
    if (values.length > 0) {
      return values;
    }
  }

  return [];
};

export const buildCodexUserInputResponse = ({ questions, reason }) => {
  const approvalAnswers = parseQuestionApprovalAnswers(reason);
  const answers = {};

  for (const question of questions) {
    const values = getQuestionAnswerValues(approvalAnswers, question);
    if (values.length > 0) {
      answers[question.id] = { answers: values };
    }
  }

  return { answers };
};

const buildQuestionUiOutput = ({ questions, reason }) => {
  const approvalAnswers = parseQuestionApprovalAnswers(reason);
  const answers = {};

  for (const question of questions) {
    const values = getQuestionAnswerValues(approvalAnswers, question);
    if (values.length > 0) {
      answers[question.question] = values.join(", ");
    }
  }

  return { answers };
};

// Persisted threads belong to an older client. Fork them before attaching
// live handlers and restore the source's archived state on either success.
async function forkSavedThread(client, resumeSessionId, options) {
  let archiveSource = false;
  try {
    await client.sendRequest("thread/unarchive", { threadId: resumeSessionId });
    archiveSource = true;
  } catch {
    // Older ephemeral threads may no longer exist.
  }
  try {
    const threadResponse = await client.sendRequest("thread/fork", {
      ...options,
      threadId: resumeSessionId,
    });
    archiveSource = true;
    return { threadResponse, resumed: true, freshReason: null };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    console.warn(
      "[codex app-server] Dream thread could not be restored; starting a new thread.",
      detail,
    );

    return {
      threadResponse: null,
      resumed: false,
      freshReason: `Codex could not restore the saved thread: ${detail}`,
    };
  } finally {
    if (archiveSource) {
      try {
        await client.sendRequest("thread/archive", {
          threadId: resumeSessionId,
        });
      } catch {
        // Keep migration best-effort; the fork carries on.
      }
    }
  }
}

function dynamicToolsFor(orchestrationTools) {
  return Object.entries(orchestrationTools).map(([name, definition]) => ({
    name,
    description: definition.description,
    // What a call may send: a field with a default
    // is optional.
    inputSchema: z.toJSONSchema(definition.inputSchema, {
      io: "input",
    }),
    deferLoading: false,
  }));
}

export const streamCodexAppServerResponse = ({
  orchestrationTools,
  abortSignal,
  permissionMode,
  mcpServers = [],
  messages,
  model,
  modelSpeed,
  chatPrompt,
  projectReferencesPrompt,
  projectPath,
  reasoningEffort,
  resumeSessionId = null,
  sessionHandoff = null,
  responseMessageMetadata,
  systemPrompt,
  agentCommand = null,
}) => {
  return streamAgentTurn({
    abortSignal,
    label: "Codex",
    messages,
    model,
    modelSpeed,
    projectPath,
    provider: "openai",
    responseMessageMetadata,
    prepareAttachments: true,
    execute: (turn, life, preparedAttachments) => {
      const root = { threadId: null, turnId: null };
      const goals = createGoalFollower(turn, life);
      const handleNotification = createNotificationHandler({
        turn,
        life,
        projectPath,
        root,
        goals,
      });
      let appServerClient = null;
      let turnStartPromise = null;
      const sendResponse = (id, result) => {
        appServerClient?.sendResponse(id, result);
      };

      const sendErrorResponse = (id, message) => {
        appServerClient?.sendErrorResponse(id, message);
      };

      const handleServerRequest = async (message) => {
        const { id, method, params } = message;

        try {
          if (method === "item/tool/call") {
            const available = () =>
              !life.ended &&
              root.turnId &&
              params?.callId &&
              params?.threadId === root.threadId &&
              params?.turnId === root.turnId &&
              !abortSignal?.aborted;
            const definition =
              available() &&
              Object.hasOwn(orchestrationTools ?? {}, params.tool)
                ? orchestrationTools[params.tool]
                : null;
            const render = params?.tool === HTML_RENDER_TOOL;
            const started =
              definition &&
              turn.toolStart({
                toolCallId: params.callId,
                toolName: params.tool,
                ...(render ? { kind: "htmlRender" } : {}),
                input: render
                  ? htmlRenderSummary(params.arguments)
                  : params.arguments,
              });
            let output = started
              ? await definition.handler(params.arguments)
              : {
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: "Tool is unavailable for this thread or turn.",
                    },
                  ],
                };
            if (started && render && !available()) {
              output = {
                isError: true,
                content: [{ type: "text", text: "Publication cancelled." }],
              };
            }
            if (started && !life.ended) {
              if (output.isError)
                turn.toolError(
                  params.callId,
                  output.content.map((item) => item.text ?? "").join("\n"),
                );
              else turn.toolOutput(params.callId, output);
            }
            sendResponse(id, {
              success: !output.isError,
              contentItems: output.content
                .filter((item) => item.type === "text")
                .map((item) => ({ type: "inputText", text: item.text })),
            });
            return;
          }
          if (method === "item/commandExecution/requestApproval") {
            const toolCallId = params?.itemId ?? `codex-command-${id}`;
            const response = await turn.approval({
              input: {
                command: params?.command ?? "",
                cwd: params?.cwd ?? null,
                reason: params?.reason ?? null,
              },
              request: { method, params },
              title: "Command",
              toolCallId,
              toolName: "runCommand",
            });
            sendResponse(id, {
              decision: chooseCodexApprovalDecision({
                approved: response.approved,
                availableDecisions: params?.availableDecisions,
                scope: response.scope,
              }),
            });
            return;
          }

          if (method === "item/fileChange/requestApproval") {
            const toolCallId = params?.itemId ?? `codex-file-change-${id}`;
            const response = await turn.approval({
              input: {
                grantRoot: params?.grantRoot ?? null,
                reason: params?.reason ?? null,
                title: params?.grantRoot
                  ? `Allow writes under ${params.grantRoot}?`
                  : "Allow file changes?",
              },
              request: { method, params },
              title: "File change",
              toolCallId,
              toolName: "writeFile",
            });
            sendResponse(id, {
              decision: chooseCodexApprovalDecision({
                approved: response.approved,
                scope: response.scope,
              }),
            });
            return;
          }

          if (method === "item/permissions/requestApproval") {
            const toolCallId = params?.itemId ?? `codex-permissions-${id}`;
            const response = await turn.approval({
              input: {
                cwd: params?.cwd ?? null,
                permissions: params?.permissions ?? null,
                reason: params?.reason ?? null,
                title: "Allow additional permissions?",
              },
              request: { method, params },
              title: "Permissions",
              toolCallId,
              toolName: "permissions",
            });

            sendResponse(id, {
              permissions: response.approved ? (params?.permissions ?? {}) : {},
              scope: response.scope === "session" ? "session" : "turn",
              strictAutoReview: false,
            });
            return;
          }

          if (method === "item/tool/requestUserInput") {
            const questions = normalizeCodexUserInputQuestions(
              params?.questions,
            );
            const toolCallId = params?.itemId ?? `codex-question-${id}`;
            const response = await turn.approval({
              input: {
                itemId: toolCallId,
                questions,
                threadId: params?.threadId ?? null,
                turnId: params?.turnId ?? null,
              },
              request: { method, params },
              title: "Question",
              toolCallId,
              toolName: "ask-user-question",
            });

            if (!response.approved) {
              const message =
                response.reason || "User cancelled the question request.";
              turn.toolError(toolCallId, message);
              sendErrorResponse(id, message);
              return;
            }

            turn.toolOutput(
              toolCallId,
              buildQuestionUiOutput({ questions, reason: response.reason }),
            );
            sendResponse(
              id,
              buildCodexUserInputResponse({
                questions,
                reason: response.reason,
              }),
            );
            return;
          }

          sendErrorResponse(
            id,
            `Unsupported Codex app-server request: ${method}`,
          );
        } catch (error) {
          sendErrorResponse(
            id,
            error instanceof Error
              ? error.message
              : "Failed to resolve approval request.",
          );
        }
      };

      const handleMessage = (message) => {
        if (!message || typeof message !== "object") {
          return;
        }

        const tokenCount = getCodexTokenCountUsage(message);
        if (tokenCount) {
          turn.usage(tokenCount.usage, tokenCount.contextWindow);
        }

        if (Object.hasOwn(message, "id") && message.method) {
          void handleServerRequest(message);
          return;
        }

        handleNotification(message);
      };

      // Stop asks Codex to interrupt the turn, which ends once Codex says
      // so (`turn/completed`), or fails after 10 s without that.
      life.onAbort(() => {
        const interruptRequest = (async () => {
          // A goal is paused first, so Codex does not start its next turn
          // with nobody following it; between turns there is nothing to
          // interrupt.
          if (goals.active && appServerClient && root.threadId) {
            try {
              const paused = await appServerClient.sendRequest(
                "thread/goal/set",
                { origin: "user", status: "paused", threadId: root.threadId },
              );
              goals.paused(paused?.goal);
            } catch (error) {
              console.warn(
                "[codex app-server] Goal could not be paused.",
                error,
              );
            }
            if (!goals.running) {
              goals.finish();
              return;
            }
          }
          if (!root.turnId && turnStartPromise) {
            try {
              const turnResponse = await turnStartPromise;
              root.turnId = turnResponse?.turn?.id ?? null;
            } catch {
              return;
            }
          }
          if (appServerClient && root.threadId && root.turnId) {
            const interruptTimeout = setTimeout(
              () => life.fail(new Error("Codex did not confirm interruption.")),
              10_000,
            );
            life.defer(() => clearTimeout(interruptTimeout));
            await appServerClient.sendRequest("turn/interrupt", {
              threadId: root.threadId,
              turnId: root.turnId,
            });
          } else life.done();
        })();
        void interruptRequest.catch(life.fail);
      });

      if (life.ended) {
        return life.settled;
      }

      const finishCommand = (started) => {
        if (started.kind === "reply") {
          goals.writeNote(started.text);
          life.done();
        } else if (started.kind === "goal") {
          goals.start(started.goal);
        } else {
          root.turnId = started.turnId ?? root.turnId;
        }
      };
      const startTurn = (
        client,
        { approvalPolicy, threadId, resumed, serviceTier, promptMessages },
      ) => {
        return client.sendRequest("turn/start", {
          approvalPolicy,
          approvalsReviewer: "user",
          ...(reasoningEffort
            ? { effort: getCodexReasoningEffort(reasoningEffort) }
            : {}),
          input: [
            {
              text: buildTurnPrompt({
                currentTurnAttachments: preparedAttachments?.promptText ?? null,
                form: {
                  ...CODEX_PROMPT_FORM,
                  bound: boundForContextWindow(
                    model ? getModelContextWindow(model) : undefined,
                  ),
                  systemPrompt,
                },
                messages: promptMessages,
                projectPath,
                chatPrompt,
                projectReferencesPrompt,
                resumed,
                sessionHandoff,
              }),
              text_elements: [],
              type: "text",
            },
          ],
          model,
          sandboxPolicy: getCodexAppTurnSandboxPolicy({
            permissionMode,
            projectPath,
          }),
          serviceTier,
          threadId,
        });
      };

      void getCodexAppServerClient({ mcpServers })
        .then(async (client) => {
          appServerClient = client;
          if (life.ended) {
            return;
          }
          const sandbox = getCodexAppSandboxMode(permissionMode);
          const approvalPolicy = getCodexAppApprovalPolicy(permissionMode);
          const serviceTier = modelSpeed === "fast" ? "fast" : null;

          const threadOptions = {
            approvalPolicy,
            approvalsReviewer: "user",
            baseInstructions: systemPrompt,
            ...(orchestrationTools?.[HTML_RENDER_TOOL] && {
              developerInstructions:
                "When asked to show a chart or interactive visual in your reply, call html_render directly without inspecting or creating files. Keep prose brief and wait for the tool to succeed before announcing it. Use fenced code for source requests.",
            }),
            // MCP servers are applied via app-server argv overrides (see
            // getCodexAppServerClient); per-thread `config` hangs turns on
            // codex-cli 0.154.x (openai/codex#45361).
            config: null,
            cwd: projectPath,
            ephemeral: false,
            model,
            modelProvider: "openai",
            sandbox,
            serviceTier,
            threadSource: "dream",
          };
          let threadId = resumeSessionId;
          let resumed = false;
          let freshReason = null;
          if (resumeSessionId && client.hasThread(resumeSessionId)) {
            resumed = true;
          } else {
            let threadResponse = null;
            if (resumeSessionId) {
              ({ threadResponse, resumed, freshReason } = await forkSavedThread(
                client,
                resumeSessionId,
                threadOptions,
              ));
            }
            if (!threadResponse) {
              threadResponse = await client.sendRequest("thread/start", {
                ...threadOptions,
                ...(orchestrationTools
                  ? { dynamicTools: dynamicToolsFor(orchestrationTools) }
                  : {}),
                experimentalRawEvents: false,
                serviceName: "Dream",
              });
            }
            threadId = threadResponse?.thread?.id;
          }
          if (!threadId) {
            throw new Error("Codex app-server did not return a thread id.");
          }
          root.threadId = threadId;
          // Unregistered when the turn ends, or at once if it already has.
          life.defer(
            client.registerThread(threadId, {
              onDisconnect: life.fail,
              onMessage: handleMessage,
            }),
          );
          turn.session(threadId, { resumed, reason: freshReason });
          if (orchestrationTools)
            turn.metadata({
              orchestrationToolSet: orchestrationToolSet(
                Object.keys(orchestrationTools),
              ),
              orchestrationToolsVersion: ORCHESTRATION_TOOLS_VERSION,
            });
          if (life.ended) {
            return;
          }

          // A command that is a prompt is sent as the user's message.
          let promptMessages = messages;
          if (agentCommand) {
            const sessionError = commandSessionError({ messages, resumed });
            if (sessionError) throw sessionError;
            const started = await startCodexCommand({
              client,
              command: agentCommand,
              projectPath,
              threadId,
            });
            if (life.ended) return;
            if (started.kind === "prompt") {
              promptMessages = [
                ...messages.slice(0, -1),
                {
                  ...messages.at(-1),
                  parts: [{ text: started.text, type: "text" }],
                },
              ];
            } else {
              finishCommand(started);
              return;
            }
          }

          turnStartPromise = startTurn(client, {
            approvalPolicy,
            threadId,
            resumed,
            serviceTier,
            promptMessages,
          });
          const turnResponse = await turnStartPromise;
          root.turnId = turnResponse?.turn?.id ?? root.turnId;
        })
        .catch((error) => {
          const appServerError = new Error(
            error instanceof Error
              ? error.message
              : "Codex app-server request failed.",
          );
          life.fail(appServerError);
        });
      return life.settled;
    },
  });
};
