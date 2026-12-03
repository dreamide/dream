CREATE TABLE `bot_runs` (
	`id` text PRIMARY KEY NOT NULL,
	`bot_id` text NOT NULL,
	`schedule_id` text,
	`chat_id` text,
	`run_id` text,
	`trigger` text NOT NULL,
	`scheduled_for` text,
	`fired_at` text NOT NULL,
	`status` text NOT NULL,
	`reason` text,
	`notified` integer DEFAULT 0 NOT NULL,
	`pinned` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`bot_id`) REFERENCES `bots`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`schedule_id`) REFERENCES `bot_schedules`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bot_runs_occurrence_unique` ON `bot_runs` (`schedule_id`,`scheduled_for`);--> statement-breakpoint
CREATE INDEX `idx_bot_runs_bot` ON `bot_runs` (`bot_id`,"fired_at" desc);--> statement-breakpoint
CREATE INDEX `idx_bot_runs_run` ON `bot_runs` (`run_id`);--> statement-breakpoint
CREATE TABLE `bot_schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`bot_id` text NOT NULL,
	`kind` text NOT NULL,
	`spec` text NOT NULL,
	`timezone` text NOT NULL,
	`prompt` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`next_run_at` text,
	`last_run_at` text,
	`missed_policy` text DEFAULT 'run-once' NOT NULL,
	`created_by` text DEFAULT 'user' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`bot_id`) REFERENCES `bots`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `idx_bot_schedules_bot` ON `bot_schedules` (`bot_id`);--> statement-breakpoint
CREATE INDEX `idx_bot_schedules_due` ON `bot_schedules` (`next_run_at`) WHERE "bot_schedules"."enabled" = 1;