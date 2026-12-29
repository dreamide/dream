// ── Translations ────────────────────────────────────────────────────────
// The runtime has no React context. `ChatRuntimeHost` hands it the current
// translators; until then (and in tests) it falls back to English.

type Translate = (key: string, values?: Record<string, string>) => string;

interface ChatRuntimeTranslators {
  chat: Translate;
  models: Translate;
}

const FALLBACK_CHAT_MESSAGES: Record<string, string> = {
  promptUnsupported:
    "Connect to a Host that supports chat prompts. Update or restart the Host if needed.",
  sendFailed: "Unable to send the message.",
  enableModelFirst: "Enable at least one model in Settings first.",
  hostNotConnected: "{host} is not connected. Send again once it is back.",
  messageStillSending: "A message to this chat is still being sent.",
  notInActiveProject:
    "This chat is no longer in the active project. Switch back to this project and try again.",
  providerCliUnavailable:
    "{provider} CLI is not available. Check Settings > Providers.",
  remoteModelUnavailable:
    "{model} is unavailable on this host. Choose another model or update the provider CLI on the host.",
  unexpectedError:
    "An unexpected error occurred. Check the developer console for details.",
};

let translators: ChatRuntimeTranslators | null = null;

export const setChatRuntimeTranslators = (
  next: ChatRuntimeTranslators | null,
) => {
  translators = next;
};

/** A `chat` message in the current locale (English until `ChatRuntimeHost` runs). */
export const chatT: Translate = (key, values) => {
  if (translators) {
    return translators.chat(key, values);
  }
  return Object.entries(values ?? {}).reduce(
    (text, [name, value]) => text.replace(`{${name}}`, value),
    FALLBACK_CHAT_MESSAGES[key] ?? key,
  );
};

export const modelT: Translate = (key) => translators?.models(key) ?? key;
