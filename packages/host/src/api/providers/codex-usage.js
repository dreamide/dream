import os from "node:os";
import path from "node:path";
import { readCodexChatGptAuthTokens } from "./codex-auth.js";
import {
  makeUsageLimitsResult,
  normalizeProviderRateLimits,
  readLocalUsageLimits,
  readUsageLimits,
  USAGE_REQUEST_TIMEOUT_MS,
} from "./usage-policy.js";

const OPENAI_CODEX_CHATGPT_USAGE_URL =
  "https://chatgpt.com/backend-api/wham/usage";
export const fetchOpenAiUsageLimits = async () => {
  const tokens = await readCodexChatGptAuthTokens();
  if (!tokens) {
    return makeUsageLimitsResult({
      error: "Run `codex login` to fetch Codex usage limits.",
      provider: "openai",
    });
  }

  return readUsageLimits({
    fallback: () =>
      readLocalUsageLimits(
        [
          path.join(os.homedir(), ".codex", "sessions"),
          path.join(os.homedir(), ".codex", "archived_sessions"),
        ],
        "codex session",
      ),
    label: "Codex",
    provider: "openai",
    readLive: async () => {
      const headers = {
        Authorization: `Bearer ${tokens.accessToken}`,
        "Content-Type": "application/json",
      };
      if (tokens.chatgptAccountId) {
        headers["ChatGPT-Account-Id"] = tokens.chatgptAccountId;
      }

      const response = await fetch(OPENAI_CODEX_CHATGPT_USAGE_URL, {
        headers,
        method: "GET",
        signal: AbortSignal.timeout(USAGE_REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`Codex usage request failed (${response.status}).`);
      }

      const payload = await response.json();
      const limits = normalizeProviderRateLimits(
        payload.rate_limit ?? payload.rate_limits,
      );
      if (limits.length === 0) {
        throw new Error("Codex returned no usage limit windows.");
      }
      return { limits, source: "codex" };
    },
  });
};
