import { LOCAL_HOST_ID } from "@dream/protocol/catalog-entries.js";
import { pickHostSettings } from "@dream/protocol/host-settings.js";
import { normalizeDefaultModelSettings } from "@dream/protocol/model-selection.js";
import type { HostSettingsResponse } from "@dream/protocol/types/host-settings.js";
import {
  getConnectedProviders,
  getModelOptionsForProvider,
} from "@/lib/ide-defaults";
import type { AppSettings } from "@/types/ide";
import type { IdeState } from "./ide-store-types";
import { DEFAULT_PROVIDER_MODELS } from "./provider-model-state";

export interface RemoteSettings {
  overrides: Partial<AppSettings>;
  canInherit: boolean;
  saving?: boolean;
  error?: string;
}

export type ProviderState = Pick<
  IdeState,
  "providerModels" | "cliLatestVersions" | "cliUpgrades"
>;
const emptyProviders: ProviderState = {
  providerModels: DEFAULT_PROVIDER_MODELS,
  cliLatestVersions: {},
  cliUpgrades: {},
};

export const providersForHost = (
  state: IdeState,
  hostId: string,
): ProviderState =>
  hostId === LOCAL_HOST_ID
    ? state
    : (state.remoteProviders?.[hostId] ?? emptyProviders);

// A saved choice stays visible if this host cannot run it. Both the default
// picker and the composer disable it until the user chooses another model.
export const hostModelGroups = (
  settings: AppSettings,
  listings: IdeState["providerModels"],
  remote: boolean,
) =>
  getConnectedProviders(settings).map((provider) => {
    const { models, installed, source } = listings[provider];
    const picked = getModelOptionsForProvider(provider, settings, models);
    const available =
      remote && source === "cli" && models.length
        ? new Set(models.map((m) => m.id))
        : undefined;
    return {
      provider,
      installed,
      models: picked,
      unavailable: available
        ? new Set(picked.filter((m) => !available.has(m.id)).map((m) => m.id))
        : undefined,
    };
  });

// Never retain the MCP portion of a settings read in the preferences cache.
export function remotePreferences(
  response: HostSettingsResponse,
): RemoteSettings {
  const keys =
    response.settingKeys ??
    (response.initialized ? Object.keys(response.settings) : []);
  return {
    overrides: pickHostSettings(
      Object.fromEntries(keys.map((key) => [key, response.settings[key]])),
    ),
    canInherit: response.settingKeys !== undefined,
  };
}

// Keep selector results stable between unrelated store writes. Only the
// explicit keys on this host shadow the home defaults, even after reconnect.
const resolved = new WeakMap<
  RemoteSettings,
  { home: AppSettings; value: AppSettings }
>();
export function settingsForHost(
  state: {
    settings: AppSettings;
    remoteSettings?: Record<string, RemoteSettings>;
  },
  hostId: string,
): AppSettings {
  const home = state.settings;
  const remote = state.remoteSettings?.[hostId];
  if (hostId === LOCAL_HOST_ID || !remote) return home;
  const cached = resolved.get(remote);
  if (cached?.home === home) return cached.value;
  const value = normalizeDefaultModelSettings({
    ...home,
    ...remote.overrides,
    mcpServers: [],
  });
  resolved.set(remote, { home, value });
  return value;
}
