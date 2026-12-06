CREATE TABLE `app_tokens` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`scopes` text NOT NULL,
	`reach` text NOT NULL,
	`permission_ceiling` text NOT NULL,
	`origins` text DEFAULT '[]' NOT NULL,
	`verifier` text NOT NULL,
	`granted_by` text NOT NULL,
	`created_at` text NOT NULL,
	`last_used_at` text,
	`expires_at` text,
	`revoked_at` text,
	CONSTRAINT "app_tokens_scopes_json" CHECK(json_valid("app_tokens"."scopes")),
	CONSTRAINT "app_tokens_reach_json" CHECK(json_valid("app_tokens"."reach")),
	CONSTRAINT "app_tokens_origins_json" CHECK(json_valid("app_tokens"."origins"))
);
--> statement-breakpoint
CREATE TABLE `project_owners` (
	`project_id` text PRIMARY KEY NOT NULL,
	`app_token_id` text NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
