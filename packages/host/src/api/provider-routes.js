import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { isProviderId } from "@dream/protocol/provider-capabilities.js";
import {
  cliUpdatesRequestSchema,
  cliUpgradeRequestSchema,
  providerModelsRequestSchema,
  providerUsageLimitsRequestSchema,
} from "@dream/protocol/schemas/providers.js";
import { fetchLatestCliVersions, upgradeCli } from "./providers/cli-updates.js";
import {
  readCodexAccessToken,
  readCodexChatGptAuthTokens,
} from "./providers/codex-auth.js";
import {
  CLAUDE_REASONING_EFFORT_MAP,
  getModelReasoningEfforts,
  normalizeClaudeCodeModel,
} from "./providers/model-options.js";
import { getProvider, listProviders } from "./providers/registry.js";
import {
  findRateLimitsObject,
  storeProviderUsageLimitSnapshot,
} from "./providers/usage-limits.js";
import { isCliCommandAvailable } from "./shared/cli.js";
import { handleJsonRoute } from "./shared/json-route.js";
import { registerRoute } from "./shared/register-route.js";

export {
  CLAUDE_REASONING_EFFORT_MAP,
  findRateLimitsObject,
  getModelReasoningEfforts,
  isCliCommandAvailable,
  normalizeClaudeCodeModel,
  readCodexAccessToken,
  readCodexChatGptAuthTokens,
  storeProviderUsageLimitSnapshot,
};

// These routes never throw for a provider problem: each answers with its
// own status in the body. A thrown error is a bug, so it is a 500.
const PROVIDER_ROUTE = { errorStatus: 500 };

export const registerProviderRoutes = (app) => {
  // Long-running: resolves when the CLI's updater exits (up to 10 minutes).
  registerRoute(app, HOST_ROUTES.cliUpgrade, (c) =>
    handleJsonRoute(
      c,
      cliUpgradeRequestSchema,
      ({ provider }) => upgradeCli(provider),
      { ...PROVIDER_ROUTE, invalidMessage: "Invalid CLI upgrade request." },
    ),
  );

  registerRoute(app, HOST_ROUTES.cliUpdates, (c) =>
    handleJsonRoute(
      c,
      cliUpdatesRequestSchema,
      async ({ force, providers }) => ({
        checkedAt: new Date().toISOString(),
        latest: await fetchLatestCliVersions({
          force: force ?? false,
          providers: Array.from(new Set(providers)),
        }),
      }),
      { ...PROVIDER_ROUTE, invalidMessage: "Invalid CLI updates request." },
    ),
  );

  registerRoute(app, HOST_ROUTES.providerModels, (c) =>
    handleJsonRoute(
      c,
      providerModelsRequestSchema,
      async (data) => {
        const force = data?.force ?? false;
        const providers = isProviderId(data?.provider)
          ? [getProvider(data.provider)]
          : listProviders();
        const results = await Promise.all(
          providers.map(async (provider) => [
            provider.id,
            await provider.fetchModels({ force }),
          ]),
        );
        return {
          ...Object.fromEntries(results),
          fetchedAt: new Date().toISOString(),
        };
      },
      {
        ...PROVIDER_ROUTE,
        invalidMessage: "Invalid provider models request.",
        // No body asks for every provider.
        missingBody: undefined,
      },
    ),
  );

  registerRoute(app, HOST_ROUTES.providerUsageLimits, (c) =>
    handleJsonRoute(
      c,
      providerUsageLimitsRequestSchema,
      ({ provider, planOnly, force }) =>
        getProvider(provider).fetchUsageLimits({ planOnly, force }),
      { ...PROVIDER_ROUTE, invalidMessage: "Invalid usage limits request." },
    ),
  );
};
