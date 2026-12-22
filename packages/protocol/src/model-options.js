// @ts-check
// Model option rules shared by the renderer and the main process: which
// reasoning efforts and speed tiers a model offers, how a model id is
// labelled, and how fetched options are normalized and deduplicated.

import {
  getConnectedProviders,
  getModelsForProvider,
  isReasoningEffort,
  normalizeModelIdFor,
  normalizeModelSpeed,
  normalizeProvider,
} from "./model-selection.js";

/** @typedef {import("./provider-capabilities.js").AiProvider} AiProvider */
/** @typedef {import("./model-selection.js").ModelSettings} ModelSettings */
/** @typedef {import("./model-selection.js").ModelSpeed} ModelSpeed */
/** @typedef {import("./model-selection.js").ReasoningEffort} ReasoningEffort */

/**
 * @typedef {object} ModelOption
 * @property {string} id
 * @property {string} label
 * @property {number} [contextWindow]
 * @property {ReasoningEffort[]} [reasoningEfforts]
 * @property {ModelSpeed[]} [speedTiers]
 */

export { normalizeModelSpeed };

const VALID_REASONING_EFFORTS = new Set([
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
]);

/** @type {Record<ReasoningEffort, string>} */
export const CLAUDE_REASONING_EFFORT_MAP = {
  high: "high",
  low: "low",
  max: "max",
  medium: "medium",
  xhigh: "high",
};

/** @type {ReasoningEffort[]} */
const OPENAI_REASONING_EFFORTS = ["low", "medium", "high", "xhigh"];
/** @type {ReasoningEffort[]} */
const ANTHROPIC_REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
/** @type {ReasoningEffort[]} */
const ANTIGRAVITY_REASONING_EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const HIDDEN_OPENAI_MODEL_LABELS = new Set(["codex auto review"]);
const HIDDEN_OPENAI_MODEL_IDS = new Set(["codex-auto-review"]);

/**
 * @param {ModelOption} model
 * @returns {boolean}
 */
export const isVisibleOpenAiModelOption = (model) => {
  const id = model?.id?.trim().toLowerCase() ?? "";
  const label = model?.label?.trim().toLowerCase() ?? "";

  return (
    !HIDDEN_OPENAI_MODEL_IDS.has(id) && !HIDDEN_OPENAI_MODEL_LABELS.has(label)
  );
};

/**
 * Accepts effort names or objects carrying one (`effort`, `value`, `id`).
 * @param {unknown} value
 * @returns {ReasoningEffort[]}
 */
export const normalizeReasoningEfforts = (value) => {
  if (!Array.isArray(value)) {
    return [];
  }

  /** @type {ReasoningEffort[]} */
  const efforts = [];
  for (const entry of value) {
    const effort =
      typeof entry === "string"
        ? entry
        : typeof entry?.effort === "string"
          ? entry.effort
          : typeof entry?.value === "string"
            ? entry.value
            : typeof entry?.id === "string"
              ? entry.id
              : null;
    if (!effort || !VALID_REASONING_EFFORTS.has(effort)) {
      continue;
    }
    if (!efforts.includes(/** @type {ReasoningEffort} */ (effort))) {
      efforts.push(/** @type {ReasoningEffort} */ (effort));
    }
  }

  return efforts;
};

/**
 * Accepts tier names or objects carrying one (`tier`). Standard is implied
 * whenever any other tier exists.
 * @param {unknown} [value]
 * @returns {ModelSpeed[]}
 */
export const normalizeModelSpeedTiers = (value = []) => {
  if (!Array.isArray(value)) {
    return [];
  }

  /** @type {ModelSpeed[]} */
  const tiers = [];
  for (const entry of value) {
    const tier =
      typeof entry === "string"
        ? entry
        : typeof entry?.tier === "string"
          ? entry.tier
          : null;
    const normalized = normalizeModelSpeed(tier);
    if (normalized === "standard" || tiers.includes(normalized)) {
      continue;
    }
    tiers.push(normalized);
  }

  return tiers.length > 0 ? ["standard", ...tiers] : [];
};

/**
 * @param {unknown} value
 * @returns {number | undefined}
 */
const normalizeContextWindow = (value) =>
  typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.trunc(value)
    : undefined;

/**
 * The reasoning efforts a model offers, or none when it has no effort knob.
 * Matches known id patterns so new models with the same naming are picked
 * up automatically.
 * @param {AiProvider} provider
 * @param {string} modelId
 * @returns {ReasoningEffort[]}
 */
export const getModelReasoningEfforts = (provider, modelId) => {
  const id = modelId.trim().toLowerCase();
  if (!id) return [];

  if (provider === "openai") {
    const isReasoning = ["gpt-5", "o1", "o3", "o4", "codex"].some(
      (prefix) =>
        id === prefix ||
        id.startsWith(`${prefix}-`) ||
        id.startsWith(`${prefix}.`),
    );
    return isReasoning ? OPENAI_REASONING_EFFORTS : [];
  }

  if (provider === "anthropic") {
    if (["opus", "opus[1m]", "sonnet", "sonnet[1m]", "haiku"].includes(id)) {
      return ANTHROPIC_REASONING_EFFORTS;
    }
    // claude-{variant}-{major}, e.g. claude-sonnet-4, claude-fable-5
    const newFormat = id.match(/^claude-[a-z][a-z0-9]*-(\d+)(?:$|-)/);
    if (newFormat) {
      const major = Number(newFormat[1]);
      if (major >= 4) return ANTHROPIC_REASONING_EFFORTS;
    }
    // claude-{major}-{minor}-{variant}, e.g. claude-3-7-sonnet
    const oldFormat = id.match(/^claude-(\d+)[-.](\d+)/);
    if (oldFormat) {
      const major = Number(oldFormat[1]);
      const minor = Number(oldFormat[2]);
      if (major > 3 || (major === 3 && minor >= 7)) {
        return ANTHROPIC_REASONING_EFFORTS;
      }
    }
    // claude-4 (no minor version, no variant)
    if (/^claude-(\d+)(?!\d)/.test(id)) {
      const majorOnly = Number(id.match(/^claude-(\d+)/)?.[1]);
      if (majorOnly >= 4) return ANTHROPIC_REASONING_EFFORTS;
    }
    return [];
  }

  if (provider === "grok") {
    return id.startsWith("grok-") && !id.includes("composer")
      ? ["low", "medium", "high"]
      : [];
  }

  if (provider === "antigravity") {
    if (!id) return [];
    if (/-(?:low|medium|high|xhigh|max)$/.test(id)) {
      return [];
    }
    if (id.startsWith("claude-") || id.includes("thinking")) {
      return [];
    }
    return ANTIGRAVITY_REASONING_EFFORTS;
  }

  return [];
};

// Claude Code fast mode (https://code.claude.com/docs/en/fast-mode) on the
// Anthropic API: Opus 5.5 and Fable 5.2, plus Opus 5 in research preview.
// Opus 5.6 is left out until its fast mode, so far only on Google Cloud, reaches
// the Anthropic API: Claude Code runs it at standard speed even with fast mode
// on. The `opus` aliases now resolve to Opus 5.6, so they are left out too.
const CLAUDE_FAST_MODE_MODELS = new Set([
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-fable-5-2",
]);

/**
 * @param {AiProvider} provider
 * @param {string} modelId
 * @returns {ModelSpeed[]}
 */
export const getModelSpeedTiers = (provider, modelId) => {
  const id = modelId.trim().toLowerCase();

  if (provider === "openai") {
    return /^gpt-5\.(4|5)(?:$|[-.])/.test(id) ? ["standard", "fast"] : [];
  }

  if (provider === "anthropic") {
    return CLAUDE_FAST_MODE_MODELS.has(id) ? ["standard", "fast"] : [];
  }

  return [];
};

/** @type {Record<string, string>} */
const OPENAI_TOKEN_LABELS = {
  audio: "Audio",
  codex: "Codex",
  gpt: "GPT",
  mini: "Mini",
  nano: "Nano",
  omni: "Omni",
  preview: "Preview",
  realtime: "Realtime",
  search: "Search",
  transcribe: "Transcribe",
  turbo: "Turbo",
};

/** @type {Record<string, string>} */
const ANTHROPIC_TOKEN_LABELS = {
  claude: "Claude",
  fable: "Fable",
  haiku: "Haiku",
  "opus[1m]": "Opus 1M",
  opus: "Opus",
  preview: "Preview",
  "sonnet[1m]": "Sonnet 1M",
  sonnet: "Sonnet",
};

/**
 * @param {AiProvider} provider
 * @param {string} token
 * @param {boolean} isFirstToken
 * @returns {string}
 */
const formatToken = (provider, token, isFirstToken) => {
  if (!token) return "";
  if (/^\d+(\.\d+)*$/.test(token)) return token;
  if (/^o\d/i.test(token)) return token.toLowerCase();
  const labels =
    provider === "openai" ? OPENAI_TOKEN_LABELS : ANTHROPIC_TOKEN_LABELS;
  const normalized = token.toLowerCase();
  const mapped = labels[normalized];
  if (mapped) return mapped;
  if (/^\d{8}$/.test(token)) return token;
  if (isFirstToken) return token.toUpperCase();
  return token.charAt(0).toUpperCase() + token.slice(1);
};

/**
 * @param {AiProvider} provider
 * @param {string} modelId
 * @returns {string}
 */
export const formatModelIdLabel = (provider, modelId) => {
  const trimmed = modelId.trim();
  if (!trimmed) return "";
  const parts = trimmed.split("-").filter(Boolean);
  if (parts.length === 0) return trimmed;
  if (provider === "openai" && parts[0]?.toLowerCase() === "gpt") {
    const [, version, ...rest] = parts;
    if (!version) return "GPT";
    const suffix = rest.map((p) => formatToken(provider, p, false)).join(" ");
    return suffix ? `GPT-${version} ${suffix}` : `GPT-${version}`;
  }
  if (provider === "grok" && parts[0]?.toLowerCase() === "grok") {
    const rest = parts
      .slice(1)
      .map((p) => formatToken(provider, p, false))
      .join(" ");
    return rest ? `Grok ${rest}` : "Grok";
  }
  if (provider === "anthropic" && parts[0]?.toLowerCase() === "claude") {
    const rest = parts
      .slice(1)
      .map((p, i) => formatToken(provider, p, i === 0))
      .join(" ");
    return rest ? `Claude ${rest}` : "Claude";
  }
  if (
    provider === "anthropic" &&
    ["opus", "opus[1m]", "sonnet", "sonnet[1m]", "haiku"].includes(
      parts[0]?.toLowerCase() ?? "",
    )
  ) {
    return `Claude ${formatToken(provider, parts[0], true)}`;
  }
  return parts.map((p, i) => formatToken(provider, p, i === 0)).join(" ");
};

/**
 * @param {AiProvider | undefined} provider
 * @param {string} id
 * @param {string | null | undefined} label
 * @returns {string}
 */
export const getModelDisplayLabel = (provider, id, label) => {
  const trimmedId = id.trim();
  const trimmedLabel = label?.trim() ?? "";
  const normalizedLabel = trimmedLabel.toLowerCase();
  const labelProvider = provider ?? inferProviderForModelLabel(trimmedId);
  const isGenericGrokLabel =
    labelProvider === "grok" &&
    trimmedId.toLowerCase().startsWith("grok-") &&
    ["grok", "grok build"].includes(normalizedLabel);
  if (
    !trimmedLabel ||
    normalizedLabel === trimmedId.toLowerCase() ||
    isGenericGrokLabel
  ) {
    return formatModelIdLabel(labelProvider, trimmedId);
  }

  return trimmedLabel;
};

/**
 * @param {string} id
 * @returns {AiProvider}
 */
const inferProviderForModelLabel = (id) => {
  const normalizedId = id.trim().toLowerCase();
  if (normalizedId.startsWith("grok-")) {
    return "grok";
  }
  if (
    normalizedId.startsWith("claude-") ||
    ["haiku", "opus", "opus[1m]", "sonnet", "sonnet[1m]"].includes(normalizedId)
  ) {
    return "anthropic";
  }

  return "openai";
};

/**
 * @param {AiProvider} provider
 * @param {string} id
 * @param {string | null} [label]
 * @param {ReasoningEffort[]} [reasoningEfforts]
 * @param {ModelSpeed[]} [speedTiers]
 * @param {number} [contextWindow]
 * @returns {ModelOption}
 */
export const createModelOption = (
  provider,
  id,
  label,
  reasoningEfforts = [],
  speedTiers = [],
  contextWindow,
) => {
  const trimmedId = id.trim();
  const trimmedLabel = label?.trim() ?? "";
  const normalizedReasoningEfforts =
    normalizeReasoningEfforts(reasoningEfforts);
  const normalizedSpeedTiers = normalizeModelSpeedTiers(speedTiers);
  const normalizedContextWindow = normalizeContextWindow(contextWindow);
  return {
    id: trimmedId,
    label: getModelDisplayLabel(provider, trimmedId, trimmedLabel),
    ...(normalizedContextWindow
      ? { contextWindow: normalizedContextWindow }
      : {}),
    ...(normalizedReasoningEfforts.length > 0
      ? { reasoningEfforts: normalizedReasoningEfforts }
      : {}),
    ...(normalizedSpeedTiers.length > 0
      ? { speedTiers: normalizedSpeedTiers }
      : {}),
  };
};

/**
 * Merges options with the same id, unioning their capabilities and keeping
 * the first label.
 * @param {ModelOption[]} models
 * @returns {ModelOption[]}
 */
export const dedupeModelOptions = (models) => {
  /** @type {Map<string, ModelOption>} */
  const seen = new Map();
  for (const model of models) {
    const id = model.id.trim();
    if (!id) continue;
    const label = getModelDisplayLabel(undefined, id, model.label);
    const reasoningEfforts = normalizeReasoningEfforts(model.reasoningEfforts);
    const speedTiers = normalizeModelSpeedTiers(model.speedTiers);
    const contextWindow = normalizeContextWindow(model.contextWindow);
    const existing = seen.get(id);
    if (!existing) {
      seen.set(id, {
        id,
        label,
        ...(contextWindow ? { contextWindow } : {}),
        ...(reasoningEfforts.length > 0 ? { reasoningEfforts } : {}),
        ...(speedTiers.length > 0 ? { speedTiers } : {}),
      });
      continue;
    }
    seen.set(id, {
      id,
      label: existing.label || label,
      ...(existing.contextWindow || contextWindow
        ? { contextWindow: existing.contextWindow ?? contextWindow }
        : {}),
      ...(existing.reasoningEfforts?.length || reasoningEfforts.length
        ? {
            reasoningEfforts: Array.from(
              new Set([
                ...(existing.reasoningEfforts ?? []),
                ...reasoningEfforts,
              ]),
            ),
          }
        : {}),
      ...(existing.speedTiers?.length || speedTiers.length
        ? {
            speedTiers: Array.from(
              new Set([...(existing.speedTiers ?? []), ...speedTiers]),
            ),
          }
        : {}),
    });
  }
  return Array.from(seen.values());
};

/**
 * The alias the Claude Code CLI is launched with. Unlike
 * `normalizeClaudeCodeModelId` (which keeps full ids for display), a full
 * id that names a family collapses to that family's alias, and an empty id
 * becomes the CLI default.
 * @param {string} modelId
 * @returns {string}
 */
export const normalizeClaudeCodeModel = (modelId) => {
  const trimmed = modelId.trim().toLowerCase();
  if (!trimmed) return "sonnet";
  const usesOneMillionContext = /\[1m\]/i.test(trimmed);
  if (trimmed.includes("opus")) {
    return usesOneMillionContext ? "opus[1m]" : "opus";
  }
  if (trimmed.includes("haiku")) return "haiku";
  if (trimmed.includes("sonnet")) {
    return usesOneMillionContext ? "sonnet[1m]" : "sonnet";
  }
  return trimmed;
};

/**
 * Approximate context-window sizes (in tokens) for well-known model
 * families. The lookup is intentionally generous: it matches on id prefixes
 * (and after a `provider/` prefix for catalogs such as OpenCode) so newly
 * released variants are picked up automatically.
 *
 * @type {Array<[RegExp, number]>}
 */
const CONTEXT_WINDOW_ENTRIES = [
  // Anthropic
  [/^(sonnet|opus)(?:\[1m\])?$/, 1_000_000],
  [/^haiku$/, 200_000],
  [/^claude-(fable|mythos)-5(?:$|-)/, 1_000_000],
  // Opus and Sonnet 5.x and later, Opus and Sonnet 4.6 and later.
  [/^claude-(sonnet|opus)-(?:[5-9]|\d{2,})(?:$|-)/, 1_000_000],
  [/^claude-(sonnet|opus)-4-(?:[6-9]|\d{2,})/, 1_000_000],
  [/^claude-haiku-4/, 200_000],
  [/^claude-3[.-]7/, 200_000],
  [/^claude-3[.-]5/, 200_000],
  [/^claude-3/, 200_000],
  [/^claude-/, 200_000],

  // OpenAI. The GPT-5 family runs through Codex, whose catalog reports the
  // 272k input share of the 400k window as the model context window.
  [/^o[134]/, 200_000],
  [/^gpt-5\.3-codex-spark(?:$|[-.])/, 128_000],
  [/^gpt-5/, 272_000],
  [/^gpt-4o/, 128_000],
  [/^gpt-4-turbo/, 128_000],
  [/^gpt-4/, 128_000],
  [/^codex-/, 200_000],

  // xAI
  [/^grok-4(?:\.\d+)?-fast/, 2_000_000],
  [/^grok-/, 256_000],

  // Google
  [/^gemini-/, 1_000_000],
];

const DEFAULT_CONTEXT_WINDOW = 128_000;

/**
 * Approximate context-window size (in tokens) for `modelId`, falling back
 * to 128k when the model is unrecognized.
 * @param {string} modelId
 * @returns {number}
 */
export const getModelContextWindow = (modelId) => {
  const id = String(modelId ?? "")
    .trim()
    .toLowerCase();
  if (!id) return DEFAULT_CONTEXT_WINDOW;
  const slash = id.indexOf("/");
  const candidates = slash > 0 ? [id, id.slice(slash + 1)] : [id];
  for (const candidate of candidates) {
    for (const [pattern, tokens] of CONTEXT_WINDOW_ENTRIES) {
      if (pattern.test(candidate)) return tokens;
    }
  }
  return DEFAULT_CONTEXT_WINDOW;
};

/**
 * A selectable model option paired with its Provider and optional dynamic
 * capabilities.
 * @typedef {object} ProviderModelOption
 * @property {AiProvider} provider
 * @property {string} id
 * @property {ReasoningEffort[]} [reasoningEfforts]
 * @property {ModelSpeed[]} [speedTiers]
 */

/**
 * @typedef {object} ModelChoiceInput
 * @property {AiProvider | string} provider
 * @property {string} model
 * @property {ModelSpeed | unknown} modelSpeed
 * @property {ReasoningEffort | null | unknown} reasoningEffort
 */

/**
 * Dynamic capabilities from `option` when reported, else the static
 * Protocol fallback for that Provider and model id.
 * @param {ProviderModelOption | null | undefined} option
 * @returns {{ reasoningEfforts: ReasoningEffort[], speedTiers: ModelSpeed[] }}
 */
export const resolveModelOptionCapabilities = (option) => {
  if (!option) {
    return { reasoningEfforts: [], speedTiers: [] };
  }
  return {
    reasoningEfforts: option.reasoningEfforts?.length
      ? option.reasoningEfforts
      : getModelReasoningEfforts(option.provider, option.id),
    speedTiers: option.speedTiers?.length
      ? option.speedTiers
      : getModelSpeedTiers(option.provider, option.id),
  };
};

/**
 * @param {unknown} value
 * @param {readonly ModelSpeed[]} availableSpeedTiers
 * @returns {ModelSpeed}
 */
export const narrowModelSpeed = (value, availableSpeedTiers) => {
  const normalized = normalizeModelSpeed(value);
  return availableSpeedTiers.length > 0 &&
    availableSpeedTiers.includes(normalized)
    ? normalized
    : "standard";
};

/**
 * Resolves `value` to a concrete effort supported by the model, or `null`
 * when the model offers no reasoning control. Callers persisting to settings
 * normalize `"medium"` to `null` via `normalizeReasoningEffort`.
 * @param {unknown} value
 * @param {readonly ReasoningEffort[]} availableReasoningEfforts
 * @returns {ReasoningEffort | null}
 */
export const narrowReasoningEffort = (value, availableReasoningEfforts) => {
  if (availableReasoningEfforts.length === 0) {
    return null;
  }
  if (isReasoningEffort(value) && availableReasoningEfforts.includes(value)) {
    return value;
  }
  return availableReasoningEfforts.includes("medium")
    ? "medium"
    : availableReasoningEfforts[0];
};

/**
 * Finds the option matching `modelId` (respecting provider-specific id
 * aliases). When multiple Providers offer the same model id,
 * `preferredProvider` breaks the tie.
 * @template {ProviderModelOption} Option
 * @param {readonly Option[]} options
 * @param {string} modelId
 * @param {AiProvider | string} [preferredProvider]
 * @returns {Option | undefined}
 */
export const findModelOption = (options, modelId, preferredProvider) => {
  const matching = options.filter(
    (option) =>
      option.id === modelId ||
      normalizeModelIdFor(option.provider, option.id) ===
        normalizeModelIdFor(option.provider, modelId),
  );
  if (matching.length === 0) return undefined;
  if (preferredProvider) {
    const preferred = normalizeProvider(preferredProvider);
    const byProvider = matching.find((option) => option.provider === preferred);
    if (byProvider) return byProvider;
  }
  return matching[0];
};

/**
 * Narrows a saved model choice against the offered `options`, returning the
 * matched option (or the first offered one), its resolved speed and concrete
 * reasoning effort, and the capabilities that produced them.
 * @template {ProviderModelOption} Option
 * @param {ModelChoiceInput} choice
 * @param {readonly Option[]} options
 * @returns {{
 *   option: Option | undefined,
 *   provider: AiProvider,
 *   model: string,
 *   modelSpeed: ModelSpeed,
 *   reasoningEffort: ReasoningEffort | null,
 *   availableModelSpeedTiers: ModelSpeed[],
 *   availableReasoningEfforts: ReasoningEffort[],
 * }}
 */
export const narrowModelSelection = (choice, options) => {
  const provider = normalizeProvider(choice.provider);
  const wanted = normalizeModelIdFor(provider, choice.model ?? "");
  const option =
    options.find(
      (candidate) =>
        candidate.provider === provider &&
        normalizeModelIdFor(candidate.provider, candidate.id) === wanted,
    ) ?? options[0];
  const selectedProvider = option?.provider ?? provider;
  const selectedModel = option?.id ?? "";
  const capabilities = resolveModelOptionCapabilities(
    option ?? { id: selectedModel, provider: selectedProvider },
  );
  return {
    availableModelSpeedTiers: capabilities.speedTiers,
    availableReasoningEfforts: capabilities.reasoningEfforts,
    model: selectedModel,
    modelSpeed: narrowModelSpeed(choice.modelSpeed, capabilities.speedTiers),
    option,
    provider: selectedProvider,
    reasoningEffort: narrowReasoningEffort(
      choice.reasoningEffort,
      capabilities.reasoningEfforts,
    ),
  };
};

/**
 * Narrows `choice` to the models enabled by `settings`; leaves `choice`
 * unchanged when no models are enabled.
 * @param {{
 *   provider: AiProvider | string,
 *   model: string,
 *   modelSpeed: ModelSpeed,
 *   reasoningEffort: ReasoningEffort | null,
 * }} choice
 * @param {ModelSettings} settings
 * @returns {{
 *   provider: AiProvider,
 *   model: string,
 *   modelSpeed: ModelSpeed,
 *   reasoningEffort: ReasoningEffort | null,
 * }}
 */
export const narrowModelChoice = (choice, settings) => {
  const options = getConnectedProviders(settings).flatMap((provider) =>
    getModelsForProvider(provider, settings).map((id) => ({ id, provider })),
  );
  if (options.length === 0) {
    return /** @type {any} */ (choice);
  }
  const narrowed = narrowModelSelection(choice, options);
  return {
    model: narrowed.model,
    modelSpeed: narrowed.modelSpeed,
    provider: narrowed.provider,
    reasoningEffort: narrowed.reasoningEffort,
  };
};
