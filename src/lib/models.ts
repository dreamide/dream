import {
  createModelOption,
  dedupeModelOptions,
  findModelOption,
  formatModelIdLabel,
  getModelContextWindow,
  getModelDisplayLabel,
  getModelReasoningEfforts,
  getModelSpeedTiers,
  isVisibleOpenAiModelOption,
  type ModelOption,
  narrowModelSelection,
  narrowModelSpeed,
  narrowReasoningEffort,
  normalizeModelSpeed,
  normalizeModelSpeedTiers,
  resolveModelOptionCapabilities,
} from "@dream/protocol/model-options.js";
import type { ModelSpeed, ReasoningEffort } from "@/types/ide";

export type { ModelSpeed, ReasoningEffort };
// The model option rules are shared with the main process, which applies
// them when it fetches each provider's catalog.
export {
  createModelOption,
  dedupeModelOptions,
  findModelOption,
  formatModelIdLabel,
  getModelContextWindow,
  getModelDisplayLabel,
  getModelReasoningEfforts,
  getModelSpeedTiers,
  isVisibleOpenAiModelOption,
  type ModelOption,
  narrowModelSelection,
  narrowModelSpeed,
  narrowReasoningEffort,
  normalizeModelSpeed,
  normalizeModelSpeedTiers,
  resolveModelOptionCapabilities,
};

/**
 * Very rough token estimate: ~4 characters per token on average.
 * This is not meant to be precise, just indicative for the UI gauge.
 */
export const estimateTokenCount = (text: string): number =>
  Math.ceil(text.length / 4);
