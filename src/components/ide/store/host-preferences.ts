import {
  getConnectedProviders,
  getModelOptionsForProvider,
} from "@/lib/ide-defaults";
import type { AppSettings } from "@/types/ide";
import type { IdeState } from "./ide-store-types";

export type ProviderState = Pick<
  IdeState,
  "providerModels" | "cliLatestVersions" | "cliUpgrades"
>;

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
