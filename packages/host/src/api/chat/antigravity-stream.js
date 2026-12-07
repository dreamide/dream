import { runAgentCli } from "../providers/agent-cli-run.js";
import {
  assertSafeAntigravityArg,
  getAntigravityCliSpawnErrorMessage,
  getAntigravityPromptInput,
  getAntigravityResultError,
  isSafeAntigravityArg,
  resolveAntigravityCliLaunch,
  resolveAntigravityEffort,
} from "../providers/antigravity-cli.js";
import { streamAgentTurn } from "./agent-turn.js";
import {
  createAntigravityTranscriptFollower,
  formatTranscriptToolOutput,
  parseTranscriptToolArgs,
} from "./antigravity-transcript.js";
import { boundForContextWindow, buildTurnPrompt } from "./turn-prompt.js";

// Antigravity CLI hard-truncates USER_INPUT from the tail at 192,000 UTF-8
// bytes (including its `<USER_REQUEST>\n` wrapper), which silently drops the
// latest user message at the end of a reconstructed transcript. Keep
// reconstructed prompts below that cap so Dream drops oldest messages first.
export const ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND = Object.freeze({
  maxBytes: 180_000,
  maxMessageChars: 40_000,
  maxToolValueChars: 6_000,
});

// The CLI takes the user's own words, so the latest message goes unlabelled
// and a first turn is sent as that message. The prompt is text only (`-p` or
// one stream-json user event), so current-turn attachments are written to a
// temporary directory (exposed via `--add-dir` when safe for the launch) and
// listed in the prompt so the agent can inspect them with its file tool.
const ANTIGRAVITY_PROMPT_FORM = {
  bound: ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND,
  label: "Antigravity",
  plain: true,
  runtimeDescription:
    "You are Google Antigravity running inside the Dream desktop IDE with native project tools.",
  systemPrompt:
    "Complete the user's request using the active project when relevant.",
};

export const resolveAntigravityContextWindow = (model) => {
  if (typeof model === "string") {
    const lower = model.toLowerCase();
    if (lower.includes("gemini")) return 1_000_000;
    if (lower.includes("claude")) return 200_000;
  }
  return undefined;
};

const normalizeAntigravityToolName = (rawName) =>
  String(rawName ?? "tool")
    .replace(/^default_api:/, "")
    .trim() || "tool";

const normalizeAntigravityToolInput = (_toolName, params) => {
  if (!params || typeof params !== "object" || Array.isArray(params)) {
    return {};
  }

  const normalized = { ...params };
  const filePath = params.Path ?? params.path ?? params.filePath;
  if (filePath) {
    normalized.filePath = filePath;
    normalized.path = filePath;
  }

  if (params.Target !== undefined) {
    normalized.old_string = params.Target;
  }
  if (params.Replacement !== undefined) {
    normalized.new_string = params.Replacement;
  }
  if (params.Content !== undefined) {
    normalized.content = params.Content;
  }
  if (params.CommandLine !== undefined && !params.command) {
    normalized.command = params.CommandLine;
  }

  return normalized;
};

const normalizeAntigravityUsage = (usage) => {
  if (!usage || typeof usage !== "object") {
    return null;
  }

  return {
    cacheReadTokens:
      typeof usage.cache_read_tokens === "number" ? usage.cache_read_tokens : 0,
    inputTokens:
      typeof usage.input_tokens === "number" ? usage.input_tokens : 0,
    outputTokens:
      typeof usage.output_tokens === "number" ? usage.output_tokens : 0,
    reasoningTokens:
      typeof usage.thinking_tokens === "number" ? usage.thinking_tokens : 0,
  };
};

export const streamAntigravityResponse = async (options) => {
  const {
    abortSignal,
    messages = [],
    model,
    modelSpeed,
    permissionMode = "ask",
    projectPath,
    projectReferencesPrompt,
    reasoningEffort,
    resumeSessionId = null,
    sessionContext = null,
    sessionHandoff = null,
    responseMessageMetadata,
    skillSlashCommand,
    transcriptPollIntervalMs,
  } = options;

  // Antigravity resumes by conversation ID, with no probe beforehand.
  const targetSessionId = resumeSessionId;

  const baseCliArgs = ["--output-format", "stream-json"];

  if (permissionMode === "full-access") {
    baseCliArgs.push("--dangerously-skip-permissions");
  } else if (permissionMode === "auto-accept-edits") {
    baseCliArgs.push("--mode", "accept-edits");
  } else {
    baseCliArgs.push("--mode", "plan");
  }

  if (!skillSlashCommand) {
    baseCliArgs.push("--disable-slash-commands");
  }

  if (targetSessionId) {
    baseCliArgs.push("--conversation", targetSessionId);
  }

  if (typeof model === "string" && model.trim()) {
    baseCliArgs.push("--model", model.trim());
  }

  const effectiveEffort = resolveAntigravityEffort(model, reasoningEffort);
  if (effectiveEffort) {
    baseCliArgs.push("--effort", effectiveEffort);
  }

  const launch = await resolveAntigravityCliLaunch();
  assertSafeAntigravityArg(launch, model, "model");
  assertSafeAntigravityArg(launch, targetSessionId, "conversation ID");

  return streamAgentTurn({
    abortSignal,
    label: "Antigravity",
    messages,
    model,
    modelSpeed,
    projectPath,
    provider: "antigravity",
    responseMessageMetadata,
    prepareAttachments: true,
    execute: async (turn, _life, preparedAttachments) => {
      turn.session(targetSessionId, {
        emit: false,
        resumed: Boolean(targetSessionId),
      });

      const finalPrompt = buildTurnPrompt({
        currentTurnAttachments: preparedAttachments?.promptText ?? null,
        form: {
          ...ANTIGRAVITY_PROMPT_FORM,
          bound: boundForContextWindow(
            resolveAntigravityContextWindow(model),
            ANTIGRAVITY_RECONSTRUCTED_PROMPT_BOUND,
          ),
        },
        messages,
        projectPath,
        projectReferencesPrompt,
        resumed: Boolean(targetSessionId),
        sessionContext,
        sessionHandoff,
        skillSlashCommand,
      });

      const cliArgs = [...baseCliArgs];
      if (preparedAttachments?.directory) {
        if (!launch.shell) {
          cliArgs.push("--add-dir", preparedAttachments.directory);
        } else {
          const normalizedDir = preparedAttachments.directory.replace(
            /\\/g,
            "/",
          );
          if (isSafeAntigravityArg(normalizedDir)) {
            cliArgs.push("--add-dir", normalizedDir);
          }
        }
      }
      const promptInput = getAntigravityPromptInput(launch, finalPrompt);
      cliArgs.push(...promptInput.args);

      let hasStreamedText = false;
      let currentConversationId = targetSessionId ?? null;
      let transcriptFollower = null;
      const activeToolSteps = new Set();
      const pendingToolCallsByStep = new Map();
      const emittedAgentSteps = new Set();
      const emittedToolCompletedSteps = new Set();
      const streamedAgentSteps = new Set();
      const streamedToolDoneSteps = new Set();

      const getBlockedStepIndex = () => {
        if (activeToolSteps.size === 0) {
          return null;
        }
        let minStep = Number.POSITIVE_INFINITY;
        for (const stepIndex of activeToolSteps) {
          if (stepIndex < minStep) {
            minStep = stepIndex;
          }
        }
        return Number.isFinite(minStep) ? minStep : null;
      };

      const handleTranscriptEntry = (entry, { compact }) => {
        const stepIndex = entry?.step_index;
        if (typeof stepIndex !== "number" || !Number.isFinite(stepIndex)) {
          return;
        }

        if (
          entry.type === "PLANNER_RESPONSE" &&
          Array.isArray(entry.tool_calls)
        ) {
          for (let index = 0; index < entry.tool_calls.length; index += 1) {
            pendingToolCallsByStep.set(stepIndex + 1 + index, {
              call: entry.tool_calls[index],
              compact,
            });
          }
        }

        const blockedStep = getBlockedStepIndex();
        if (blockedStep === null || stepIndex <= blockedStep) {
          return;
        }

        if (entry.type === "PLANNER_RESPONSE") {
          if (
            emittedAgentSteps.has(stepIndex) ||
            streamedAgentSteps.has(stepIndex)
          ) {
            return;
          }
          emittedAgentSteps.add(stepIndex);

          if (typeof entry.thinking === "string" && entry.thinking) {
            turn.reasoning(entry.thinking);
          }
          if (typeof entry.content === "string" && entry.content) {
            hasStreamedText = true;
            turn.text(entry.content);
          }
          turn.closeText();

          if (Array.isArray(entry.tool_calls)) {
            for (let index = 0; index < entry.tool_calls.length; index += 1) {
              const toolStepIndex = stepIndex + 1 + index;
              if (
                emittedToolCompletedSteps.has(toolStepIndex) ||
                streamedToolDoneSteps.has(toolStepIndex)
              ) {
                continue;
              }
              const call = entry.tool_calls[index];
              const rawName = call?.name ?? "tool";
              const toolName = normalizeAntigravityToolName(rawName);
              const toolCallId = `antigravity-step-${toolStepIndex}`;
              const input = normalizeAntigravityToolInput(
                rawName,
                parseTranscriptToolArgs(call?.args, { compact }),
              );
              turn.toolStart({ input, toolCallId, toolName });
            }
          }
          return;
        }

        if (entry.type === "GENERIC") {
          if (
            emittedToolCompletedSteps.has(stepIndex) ||
            streamedToolDoneSteps.has(stepIndex)
          ) {
            return;
          }
          const planned = pendingToolCallsByStep.get(stepIndex);
          const rawName = planned?.call?.name ?? "tool";
          const toolName = normalizeAntigravityToolName(rawName);
          const toolCallId = `antigravity-step-${stepIndex}`;
          if (!turn.hasStartedTool(toolCallId)) {
            const input = normalizeAntigravityToolInput(
              rawName,
              parseTranscriptToolArgs(planned?.call?.args, {
                compact: planned?.compact ?? compact,
              }),
            );
            turn.toolStart({ input, toolCallId, toolName });
          }

          if (entry.status === "RUNNING") {
            return;
          }

          if (entry.status === "ERROR" || entry.status === "CANCELED") {
            emittedToolCompletedSteps.add(stepIndex);
            const errorText =
              (typeof entry.error === "string" && entry.error.trim()) ||
              formatTranscriptToolOutput(entry.content) ||
              "Antigravity tool failed.";
            turn.toolError(toolCallId, errorText);
            return;
          }

          if (entry.status === "DONE") {
            emittedToolCompletedSteps.add(stepIndex);
            turn.toolOutput(
              toolCallId,
              formatTranscriptToolOutput(entry.content),
            );
          }
        }
      };

      const syncTranscriptFollower = () => {
        if (activeToolSteps.size === 0 || !currentConversationId) {
          transcriptFollower?.stop();
          return;
        }
        if (!transcriptFollower) {
          transcriptFollower = createAntigravityTranscriptFollower({
            conversationId: currentConversationId,
            onEntry: handleTranscriptEntry,
            pollIntervalMs: transcriptPollIntervalMs,
            signal: abortSignal,
          });
        }
        transcriptFollower.start();
      };

      const recordConversationId = (conversationId) => {
        if (typeof conversationId !== "string" || !conversationId.trim()) {
          return;
        }
        const trimmed = conversationId.trim();
        if (trimmed === currentConversationId) {
          return;
        }
        currentConversationId = trimmed;
        transcriptFollower?.close();
        transcriptFollower = null;
        syncTranscriptFollower();
      };

      // A thrown error ends the turn once the CLI exits.
      const handleEvent = (event) => {
        if (!event || typeof event !== "object") {
          return;
        }

        if (event.event === "init") {
          if (typeof event.conversation_id === "string") {
            recordConversationId(event.conversation_id);
            turn.session(event.conversation_id);
          }
          return;
        }

        if (event.event === "step_update" && event.step_update) {
          const update = event.step_update;
          if (typeof update.conversation_id === "string") {
            recordConversationId(update.conversation_id);
            turn.session(update.conversation_id);
          }
          const stepIndex =
            typeof update.step_index === "number" &&
            Number.isFinite(update.step_index)
              ? update.step_index
              : null;

          if (update.step_type === "agent_response") {
            if (stepIndex !== null && emittedAgentSteps.has(stepIndex)) {
              return;
            }
            if (stepIndex !== null) {
              streamedAgentSteps.add(stepIndex);
            }
            if (update.thought_delta) {
              turn.reasoning(update.thought_delta);
            }
            if (update.reasoning_delta) {
              turn.reasoning(update.reasoning_delta);
            }
            if (update.text_delta) {
              hasStreamedText = true;
              turn.text(update.text_delta);
            }
            if (update.state === "DONE") {
              turn.closeText();
            }
            return;
          }

          if (update.step_type === "tool") {
            const rawName =
              update.tool_name ?? update.tool_info?.tool_name ?? "tool";
            const toolName = normalizeAntigravityToolName(rawName);
            const toolCallId =
              update.tool_call_id ??
              `antigravity-step-${update.step_index ?? 0}`;
            const input = normalizeAntigravityToolInput(
              rawName,
              update.tool_info?.parameters,
            );

            if (update.state === "ACTIVE") {
              if (
                stepIndex !== null &&
                emittedToolCompletedSteps.has(stepIndex)
              ) {
                return;
              }
              turn.toolStart({ input, toolCallId, toolName });
              if (stepIndex !== null) {
                activeToolSteps.add(stepIndex);
                syncTranscriptFollower();
              }
            } else if (update.state === "DONE") {
              if (stepIndex !== null) {
                activeToolSteps.delete(stepIndex);
                streamedToolDoneSteps.add(stepIndex);
                syncTranscriptFollower();
                if (emittedToolCompletedSteps.has(stepIndex)) {
                  return;
                }
              }
              if (!turn.hasStartedTool(toolCallId)) {
                turn.toolStart({ input, toolCallId, toolName });
              }
              if (
                (toolName === "run_command" || toolName === "runCommand") &&
                update.tool_info?.output === undefined
              ) {
                turn.toolError(toolCallId, "Action was denied (headless mode)");
              } else {
                // A successful tool such as search_web may have no result.
                turn.toolOutput(toolCallId, update.tool_info?.output);
              }
            } else if (update.state === "ERROR") {
              if (stepIndex !== null) {
                activeToolSteps.delete(stepIndex);
                streamedToolDoneSteps.add(stepIndex);
                syncTranscriptFollower();
                if (emittedToolCompletedSteps.has(stepIndex)) {
                  return;
                }
              }
              if (!turn.hasStartedTool(toolCallId)) {
                turn.toolStart({ input, toolCallId, toolName });
              }
              const rawError =
                update.tool_info?.error ??
                update.error ??
                "Antigravity tool failed.";
              const errorText =
                typeof rawError === "object" && rawError !== null
                  ? rawError.message || JSON.stringify(rawError)
                  : String(rawError);
              turn.toolError(toolCallId, errorText);
            }
            return;
          }

          return;
        }

        if (event.event === "result" && event.result) {
          const result = event.result;
          if (typeof result.conversation_id === "string") {
            recordConversationId(result.conversation_id);
            turn.session(result.conversation_id);
          }
          if (result.usage) {
            const formattedUsage = normalizeAntigravityUsage(result.usage);
            if (formattedUsage) {
              turn.usage(
                formattedUsage,
                resolveAntigravityContextWindow(model),
              );
            }
          }
          if (!hasStreamedText && typeof result.response === "string") {
            hasStreamedText = true;
            turn.text(result.response);
          }
          if (
            Array.isArray(result.denied_actions) &&
            result.denied_actions.length > 0
          ) {
            for (const [index, action] of result.denied_actions.entries()) {
              const toolCallId = `antigravity-denied-${index}`;
              const actionName =
                action.display_name || action.action || "action";
              turn.toolStart({
                input: action,
                toolCallId,
                toolName: actionName,
              });
              turn.toolError(
                toolCallId,
                `Actions denied by policy: ${actionName}`,
              );
            }
          }
          const resultError = getAntigravityResultError(result);
          if (resultError) {
            throw new Error(resultError);
          }
        }
      };

      // A stop rejects once the process tree is stopped; streamAgentTurn
      // drops errors after the turn was aborted.
      try {
        await runAgentCli({
          args: cliArgs,
          cwd: projectPath,
          label: "Antigravity",
          launch,
          onEvent: handleEvent,
          signal: abortSignal,
          spawnErrorMessage: getAntigravityCliSpawnErrorMessage,
          stdin: promptInput.stdin,
        });
      } finally {
        transcriptFollower?.close();
      }
    },
  });
};
