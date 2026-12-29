CREATE TABLE `run_attempts` (
	`run_id` text PRIMARY KEY NOT NULL,
	`prompt_row` text,
	`reply_row` text,
	FOREIGN KEY (`run_id`) REFERENCES `chat_runs`(`id`) ON UPDATE no action ON DELETE cascade
);
