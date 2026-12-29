import { z } from "zod";
import { CHAT_PROMPT_LIMIT } from "../catalog-entries.js";
import { CHAT_PERMISSION_MODES } from "../chat-permissions.js";
import { MCP_SERVER_NAME_PATTERN, MCP_TRANSPORTS } from "../mcp-servers.js";
import { MODEL_SPEEDS, REASONING_EFFORTS } from "../model-selection.js";
import { PROVIDER_IDS } from "../provider-capabilities.js";

const providerSchema = z.enum(PROVIDER_IDS);
const modelSpeedSchema = z.enum(MODEL_SPEEDS);

export const mcpServerConfigSchema = z
  .object({
    id: z.string().min(1),
    name: z.string().regex(MCP_SERVER_NAME_PATTERN),
    transport: z.enum(MCP_TRANSPORTS),
    command: z.string().default(""),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    url: z.string().default(""),
    headers: z.record(z.string(), z.string()).default({}),
    enabled: z.boolean().default(true),
    createdAt: z.string().optional(),
  })
  .superRefine((value, context) => {
    if (value.transport === "stdio" && value.command.trim().length === 0) {
      context.addIssue({
        code: "custom",
        message: "stdio MCP servers require a command",
        path: ["command"],
      });
    }
    if (value.transport !== "stdio" && value.url.trim().length === 0) {
      context.addIssue({
        code: "custom",
        message: "http/sse MCP servers require a url",
        path: ["url"],
      });
    }
  });

export const chatRequestBodySchema = z.object({
  // Each run setting a request leaves out is its chat's, its Project's or the
  // Host's (run-config.js).
  permissionMode: z.enum(CHAT_PERMISSION_MODES).optional(),
  messages: z.array(z.unknown()),
  model: z.string().min(1).optional(),
  modelLabel: z.string().min(1).optional(),
  projectReferences: z
    .array(
      z.object({
        kind: z.enum(["file", "folder"]),
        name: z.string().min(1).optional(),
        parentPath: z.string().optional(),
        path: z.string().min(1),
      }),
    )
    .default([]),
  projectPath: z.string().min(1).optional(),
  provider: providerSchema.optional(),
  remoteConversationId: z.string().nullable().optional(),
  remoteConversationModel: z.string().nullable().optional(),
  remoteConversationModelSpeed: modelSpeedSchema.nullable().optional(),
  remoteConversationProjectPath: z.string().nullable().optional(),
  modelSpeed: modelSpeedSchema.optional(),
  modelSpeedLabel: z.string().min(1).optional(),
  reasoningEffort: z.enum(REASONING_EFFORTS).nullable().optional(),
  reasoningLabel: z.string().min(1).optional(),
  chatId: z.string().min(1).optional(),
  checkpointsEnabled: z.boolean().optional(),
  projectId: z.string().min(1).optional(),
  threadId: z.string().min(1).optional(),
  mcpServers: z.array(mcpServerConfigSchema).optional(),
});

export const formatProjectReferencesForPrompt = (projectReferences) => {
  if (!Array.isArray(projectReferences) || projectReferences.length === 0) {
    return null;
  }

  const lines = projectReferences.map((reference) => {
    const kind = reference.kind === "folder" ? "folder" : "file";
    const name = reference.name ? ` (${reference.name})` : "";
    return `- ${kind}${name}: ${reference.path}`;
  });

  return [
    "Current turn project references:",
    ...lines,
    "Use these referenced project paths as the user's selected context. Read referenced files or inspect referenced folders with the project tools before making claims about their contents.",
  ].join("\n");
};

export const chatSubmitRequestSchema = chatRequestBodySchema
  .omit({ messages: true })
  .extend({
    chatId: z.string().min(1),
    // The Host checks the snapshot against the catalog atomically at enqueue.
    chatPrompt: z.string().max(CHAT_PROMPT_LIMIT).optional(),
    requestId: z.string().min(1).max(200),
    message: z.object({
      id: z.string().min(1),
      role: z.literal("user"),
      parts: z
        .array(
          z.discriminatedUnion("type", [
            z.object({ type: z.literal("text"), text: z.string() }),
            z.object({
              type: z.literal("file"),
              url: z.string(),
              mediaType: z.string(),
              filename: z.string().optional(),
            }),
          ]),
        )
        .min(1),
      metadata: z.record(z.string(), z.unknown()).optional(),
    }),
  });
export const chatQueueRequestSchema = z.object({ chatId: z.string().min(1) });
export const chatQueueControlSchema = chatQueueRequestSchema
  .extend({
    action: z.enum(["pause", "resume", "cancel", "retry"]),
    id: z.string().min(1).optional(),
  })
  .refine(
    (input) => !["cancel", "retry"].includes(input.action) || Boolean(input.id),
    "A run ID is required.",
  );

export const chatTitleRequestBodySchema = z.object({
  fallbackModel: z.string().min(1).optional(),
  projectPath: z.string().min(1),
  promptText: z.string(),
  provider: providerSchema,
});

export const DEFAULT_TOOL_STEP_LIMIT = 8;
export const REASONING_TOOL_STEP_LIMIT = 50;

export const chatStopRequestSchema = z.object({ chatId: z.string().min(1) });
