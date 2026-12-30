import {
  PROVIDER_CAPABILITIES,
  PROVIDER_IDS,
} from "@dream/protocol/provider-capabilities.js";
import type { AiProvider } from "@/types/ide";
import type { IdeState } from "../store/ide-store-types";

/**
 * Whether a provider's agent can create images. That is a tool its agent
 * calls, so it holds for all its models, unless its account says otherwise.
 */
export const canCreateImages = (
  provider: AiProvider,
  listings: IdeState["providerModels"],
) =>
  PROVIDER_CAPABILITIES[provider].images && listings[provider].images !== false;

export const imageProviders = (listings: IdeState["providerModels"]) =>
  PROVIDER_IDS.filter((provider) => canCreateImages(provider, listings));
