/**
 * Send-time handling of Agent commands.
 *
 * An Agent command is a message whose first token is `/name`, with the rest
 * of the message as its arguments, where `name` is in the provider's command
 * catalog (commands/index.js). The agent runs it itself: Dream never expands
 * one. A message carries at most one, and a message that is one is not also
 * read for `$skill` mentions.
 *
 * How each provider takes a command is data on its capabilities
 * (@dream/protocol/provider-capabilities.js); the adapter that runs the turn
 * applies it. A name outside the catalog leaves the message as prose, so a
 * path such as `/etc is read-only` is never run as a command. A skill that
 * Claude or Grok runs when typed as `/name` is run the same way, though the
 * `/` menu offers it as a `$` mention instead.
 */

import { getProviderCapabilities } from "@dream/protocol/provider-capabilities.js";
import { listProviderCommands } from "../commands/index.js";
import { getMessageText } from "./skill-dispatch.js";
import { getLatestUserMessage } from "./turn-prompt.js";

const COMMAND_PATTERN = /^\/([a-zA-Z][a-zA-Z0-9:_-]*)(?:\s+([\s\S]*))?$/;

/**
 * `/name args` read off a message's text, or null.
 * @param {string} text
 * @returns {{ name: string, arguments: string } | null}
 */
export const parseAgentCommand = (text) => {
  const match = COMMAND_PATTERN.exec(String(text ?? "").trim());
  if (!match) return null;
  return { arguments: (match[2] ?? "").trim(), name: match[1] };
};

/** What an Agent command looks like typed: `/name args`. */
export const formatAgentCommand = ({ name, arguments: args }) =>
  args ? `/${name} ${args}` : `/${name}`;

/**
 * The command `text` runs on `provider`, matched against its catalog by name
 * or alias, or null. The command keeps the catalog's spelling of the name.
 */
export const planCommandDispatch = ({ commands, provider, text }) => {
  if (!getProviderCapabilities(provider).commands) return null;
  const parsed = parseAgentCommand(text);
  if (!parsed || !Array.isArray(commands)) return null;
  const wanted = parsed.name.toLowerCase();
  const command = commands.find(
    (entry) =>
      entry.name.toLowerCase() === wanted ||
      entry.aliases?.some((alias) => alias.toLowerCase() === wanted),
  );
  return command ? { arguments: parsed.arguments, name: command.name } : null;
};

/**
 * Looks up the provider's commands (cached) and plans the dispatch for the
 * latest user message. Never throws: a catalog failure sends the message as
 * prose.
 */
export const resolveCommandDispatch = async ({
  messages,
  projectPath,
  provider,
}) => {
  if (!getProviderCapabilities(provider).commands) return null;
  // A turn that continues an assistant message is not a new command.
  if (!Array.isArray(messages) || messages.at(-1)?.role !== "user") {
    return null;
  }
  const text = getMessageText(getLatestUserMessage(messages));
  if (!parseAgentCommand(text)) return null;
  try {
    const { commands, skillCommands = [] } = await listProviderCommands({
      projectPath,
      provider,
    });
    return planCommandDispatch({
      commands: [...commands, ...skillCommands],
      provider,
      text,
    });
  } catch (error) {
    console.warn(
      "[commands] Command lookup failed; sending the message as prose.",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
};

/**
 * A command runs in the agent's own session. Without it, an agent given only
 * the command would not know the conversation, so a command on a chat with
 * earlier messages whose session was not resumed is refused. A chat's first
 * message may be one.
 */
export const commandSessionError = ({ messages, resumed }) =>
  !resumed && Array.isArray(messages) && messages.length > 1
    ? new Error(
        "This command needs the agent's own session, which it no longer has. Send an ordinary message first, then the command.",
      )
    : null;
