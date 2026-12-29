CREATE TABLE IF NOT EXISTS `html_documents` (
	`chat_id` text NOT NULL,
	`attachment_id` text NOT NULL,
	`message_row` text,
	`html` text NOT NULL,
	PRIMARY KEY(`chat_id`, `attachment_id`),
	FOREIGN KEY (`chat_id`) REFERENCES `chats`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_row`) REFERENCES `chat_messages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS `idx_html_documents_message` ON `html_documents` (`message_row`);
