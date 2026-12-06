CREATE TABLE `bots` (
	`id` text PRIMARY KEY NOT NULL,
	`project_id` text NOT NULL,
	`home_chat_id` text NOT NULL,
	`name` text NOT NULL,
	`avatar` text DEFAULT '{}' NOT NULL,
	`provider` text NOT NULL,
	`model` text NOT NULL,
	`reasoning_effort` text,
	`permission_limit` text DEFAULT 'auto-accept-edits' NOT NULL,
	`mcp_servers` text DEFAULT '[]' NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "bots_avatar_json" CHECK(json_valid("bots"."avatar")),
	CONSTRAINT "bots_mcp_servers_json" CHECK(json_valid("bots"."mcp_servers"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bots_project_unique` ON `bots` (`project_id`);