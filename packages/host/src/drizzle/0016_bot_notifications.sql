CREATE TABLE `bot_notifications` (
	`id` text PRIMARY KEY NOT NULL,
	`bot_id` text NOT NULL,
	`run_id` text,
	`chat_id` text,
	`kind` text NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`urgency` text DEFAULT 'normal' NOT NULL,
	`created_at` text NOT NULL,
	`read_at` text,
	`delivered_at` text,
	FOREIGN KEY (`bot_id`) REFERENCES `bots`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`run_id`) REFERENCES `bot_runs`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_bot_notifications_bot` ON `bot_notifications` (`bot_id`,"created_at" desc);--> statement-breakpoint
CREATE INDEX `idx_bot_notifications_undelivered` ON `bot_notifications` (`created_at`) WHERE "bot_notifications"."delivered_at" IS NULL;