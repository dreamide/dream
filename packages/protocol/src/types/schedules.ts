// A schedule (GLOSSARY.md, Schedule) and what it leaves on the chats it
// starts.
import type { ChatPermissionMode } from "../chat-permissions.js";
import type { ModelSpeed, ReasoningEffort } from "../model-selection.js";
import type { AiProvider } from "../provider-capabilities.js";

/** A file or folder of the Project a schedule's prompt names. */
export interface ScheduleReference {
  kind: "file" | "folder";
  name?: string;
  parentPath?: string;
  path: string;
}

/** Times passed over because the schedule's last chat was not finished. */
export interface ScheduleSkip {
  count: number;
  /** The latest time passed over. */
  lastAt: string;
  /** The chat that was not finished, and when it started. */
  chatId: string;
  chatStartedAt: string;
  /** `waiting` on an approval, or still `running`. */
  reason: "running" | "waiting";
}

export interface Schedule {
  id: string;
  projectId: string;
  /** Optional on hosts without `schedule-titles`; empty string when unset. */
  title?: string;
  prompt: string;
  references: ScheduleReference[];
  /** `$skill` names the prompt mentions. */
  skills: string[];
  /** A five-field cron expression, or one ISO time with its offset. */
  kind: "cron" | "once";
  spec: string;
  /** The IANA timezone its times are in. */
  timezone: string;
  provider: AiProvider;
  model: string;
  modelSpeed: ModelSpeed;
  reasoningEffort: ReasoningEffort | null;
  permissionMode: ChatPermissionMode;
  /** False while paused. */
  enabled: boolean;
  /** Null while paused, and once a one-off time has passed. */
  nextAt: string | null;
  /** Times passed over since its last chat; null when there are none. */
  skipped: ScheduleSkip | null;
  createdAt: string;
  updatedAt: string;
}

/** What a chat a schedule started keeps of it. */
export interface ChatSchedule {
  id: string;
  /** What the schedule was called then. */
  name: string;
  /** The run the schedule started, among the chat's own. */
  runId: string;
  /** The time it was due; null when the user started it. */
  dueAt: string | null;
  startedAt: string;
  /** Whether it started well after it was due. */
  late: boolean;
  /** Times passed over just before it. */
  skipped: ScheduleSkip | null;
  /** Its last turn ended and nobody has opened the chat since. */
  unread: boolean;
}

export interface SchedulesResponse {
  schedules: Schedule[];
}

export interface ScheduleStartResponse {
  chatId: string;
}
