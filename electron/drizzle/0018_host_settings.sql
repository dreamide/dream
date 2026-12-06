CREATE TABLE `host_mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`sort_order` integer DEFAULT 0 NOT NULL,
	`definition` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "host_mcp_servers_definition_json" CHECK(json_valid("host_mcp_servers"."definition"))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `host_mcp_servers_name_unique` ON `host_mcp_servers` (`name`);--> statement-breakpoint
CREATE TABLE `host_settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text NOT NULL,
	CONSTRAINT "host_settings_value_json" CHECK(json_valid("host_settings"."value"))
);
