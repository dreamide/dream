// Schedules: a prompt the Host sends in a new chat at set times.
import { z } from "zod";
import { CHAT_PERMISSION_MODES } from "../chat-permissions.js";
import { MODEL_SPEEDS, REASONING_EFFORTS } from "../model-selection.js";
import { PROVIDER_IDS } from "../provider-capabilities.js";
import {
  SCHEDULE_KINDS,
  SCHEDULE_PROMPT_MAX_LENGTH,
  SCHEDULE_TITLE_MAX_LENGTH,
} from "../schedule-times.js";

const id = z.string().min(1).max(200);

export const scheduleListRequestSchema = z.object({ projectId: id });

const scheduleFieldsSchema = z.object({
  title: z.string().trim().max(SCHEDULE_TITLE_MAX_LENGTH).default(""),
  prompt: z.string().trim().min(1).max(SCHEDULE_PROMPT_MAX_LENGTH),
  references: z
    .array(
      z.object({
        kind: z.enum(["file", "folder"]),
        name: z.string().min(1).optional(),
        parentPath: z.string().optional(),
        path: z.string().min(1),
      }),
    )
    .max(200)
    .default([]),
  skills: z.array(z.string().min(1).max(200)).max(200).default([]),
  kind: z.enum(SCHEDULE_KINDS),
  spec: z.string().min(1).max(200),
  timezone: z.string().min(1).max(100),
  provider: z.enum(PROVIDER_IDS),
  model: z.string().min(1).max(300),
  modelSpeed: z.enum(MODEL_SPEEDS).default("standard"),
  reasoningEffort: z.enum(REASONING_EFFORTS).nullable().default(null),
  permissionMode: z.enum(CHAT_PERMISSION_MODES),
});

export const scheduleCreateRequestSchema = scheduleFieldsSchema.extend({
  projectId: id,
});

/** The whole form again: what it says replaces the schedule's own. */
export const scheduleUpdateRequestSchema = scheduleFieldsSchema.extend({ id });

export const schedulePauseRequestSchema = z.object({
  id,
  paused: z.boolean(),
});

/** One schedule, to delete or to start a chat of now. */
export const scheduleRequestSchema = z.object({ id });

/** The user opened a chat a schedule started. */
export const chatSeenRequestSchema = z.object({ chatId: id });
