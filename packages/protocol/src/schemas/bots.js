// Requests to the Bot routes: a Bot, its schedules and its notifications.
import { z } from "zod";
import {
  BOT_SCHEDULE_KINDS,
  BOT_SCHEDULE_MISSED_POLICIES,
} from "../bot-schedule-times.js";
import { CHAT_PERMISSION_MODES } from "../chat-permissions.js";
import { mcpServerConfigSchema } from "./chat.js";

const providerSchema = z.enum([
  "openai",
  "anthropic",
  "opencode",
  "grok",
  "antigravity",
]);
const modelSpeedSchema = z.enum(["standard", "fast"]);
const reasoningEffortSchema = z
  .enum(["low", "medium", "high", "xhigh", "max"])
  .nullable();
const avatarSchema = z
  .object({
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/)
      .optional(),
    emoji: z.string().max(16).optional(),
    image: z
      .string()
      .regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/)
      .max(200_000)
      .optional(),
  })
  .strict();
const nameSchema = z.string().trim().min(1).max(80);

export const botCreateRequestSchema = z.object({
  name: nameSchema,
  provider: providerSchema,
  model: z.string().min(1),
  modelSpeed: modelSpeedSchema.optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  permissionLimit: z.enum(CHAT_PERMISSION_MODES).optional(),
  instructions: z.string().max(20_000).optional(),
  avatar: avatarSchema.optional(),
  mcpServers: z.array(mcpServerConfigSchema).max(32).optional(),
});

export const botUpdateRequestSchema = z.object({
  id: z.string().min(1),
  name: nameSchema.optional(),
  provider: providerSchema.optional(),
  model: z.string().min(1).optional(),
  modelSpeed: modelSpeedSchema.optional(),
  reasoningEffort: reasoningEffortSchema.optional(),
  permissionLimit: z.enum(CHAT_PERMISSION_MODES).optional(),
  instructions: z.string().max(20_000).optional(),
  avatar: avatarSchema.optional(),
  mcpServers: z.array(mcpServerConfigSchema).max(32).optional(),
});

export const botIdRequestSchema = z.object({ id: z.string().min(1) });

const scheduleFields = {
  kind: z.enum(BOT_SCHEDULE_KINDS),
  spec: z.string().trim().min(1).max(200),
  timezone: z.string().min(1).max(100),
  prompt: z.string().trim().min(1).max(20_000),
  missedPolicy: z.enum(BOT_SCHEDULE_MISSED_POLICIES),
  enabled: z.boolean(),
};

export const botScheduleCreateRequestSchema = z.object({
  botId: z.string().min(1),
  ...scheduleFields,
  missedPolicy: scheduleFields.missedPolicy.optional(),
  enabled: scheduleFields.enabled.optional(),
});

export const botScheduleUpdateRequestSchema = z
  .object(scheduleFields)
  .partial()
  .extend({
    id: z.string().min(1),
    expectedUpdatedAt: z.string().min(1).optional(),
  });

export const botIdOfRequestSchema = z.object({ botId: z.string().min(1) });

export const botRunPinRequestSchema = z.object({
  id: z.string().min(1),
  pinned: z.boolean(),
});

export const botNotificationsDeliverRequestSchema = z.object({
  /** The Bots the client knows, whose notifications it can show. */
  botIds: z.array(z.string().min(1)).max(500),
});

export const botNotificationsReadRequestSchema = z.object({
  botId: z.string().min(1),
  /** The ones to mark; all of the Bot's when absent. */
  ids: z.array(z.string().min(1)).max(500).optional(),
});
