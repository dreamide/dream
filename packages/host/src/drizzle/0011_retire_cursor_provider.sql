-- Cursor became Grok Build and its agent provider was removed. Chats and
-- projects saved on Cursor continue on Grok; model settling picks a Grok
-- model (or the default provider when Grok is not connected) on load. A
-- moved chat forgets Cursor's native session id, which Grok cannot resume.
UPDATE `chats`
SET `metadata` = json_set(
	json_remove(`metadata`, '$.remoteConversation'),
	'$.modelSelection.provider',
	'grok'
)
WHERE json_extract(`metadata`, '$.modelSelection.provider') = 'cursor';--> statement-breakpoint
UPDATE `projects`
SET `metadata` = json_set(`metadata`, '$.modelSelection.provider', 'grok')
WHERE json_extract(`metadata`, '$.modelSelection.provider') = 'cursor';--> statement-breakpoint
UPDATE `workspace_projects`
SET `snapshot` = json_set(`snapshot`, '$.provider', 'grok')
WHERE json_extract(`snapshot`, '$.provider') = 'cursor';--> statement-breakpoint
DELETE FROM `provider_sessions` WHERE `provider` = 'cursor';--> statement-breakpoint
DELETE FROM `config` WHERE `key` = 'settings.cursorSelectedModels';
