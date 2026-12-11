DROP TABLE `bot_notifications`;--> statement-breakpoint
DROP TABLE `bot_runs`;--> statement-breakpoint
DROP TABLE `bot_schedules`;--> statement-breakpoint
DELETE FROM `projects` WHERE `id` IN (SELECT `project_id` FROM `bots`) OR json_extract(`metadata`, '$.standalone.kind') = 'bot';--> statement-breakpoint
DROP TABLE `bots`;--> statement-breakpoint
DELETE FROM `workspace_projects` WHERE json_extract(`snapshot`, '$.standalone.kind') = 'bot';
