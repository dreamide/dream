CREATE TABLE `schedules` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`prompt` text NOT NULL,
	`mentions` text DEFAULT '{}' NOT NULL,
	`kind` text NOT NULL,
	`spec` text NOT NULL,
	`timezone` text NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`model_speed` text NOT NULL,
	`reasoning_effort` text,
	`permission_mode` text NOT NULL,
	`enabled` integer DEFAULT 1 NOT NULL,
	`next_at` text,
	`skipped` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "schedules_mentions_json" CHECK(json_valid("schedules"."mentions")),
	CONSTRAINT "schedules_skipped_json" CHECK("schedules"."skipped" IS NULL OR json_valid("schedules"."skipped"))
);
--> statement-breakpoint
CREATE INDEX `idx_schedules_project` ON `schedules` (`project_id`);--> statement-breakpoint
CREATE INDEX `idx_schedules_next` ON `schedules` (`next_at`);