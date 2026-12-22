import assert from "node:assert/strict";
import { describe, test } from "vitest";
import {
  findModelOption,
  narrowModelChoice,
  narrowModelSelection,
  narrowModelSpeed,
  narrowReasoningEffort,
  resolveModelOptionCapabilities,
} from "./model-options.js";
import {
  decodeSelectedModels,
  normalizeReasoningEffort,
  withSelectedModels,
} from "./model-selection.js";

const DEFAULT_SETTINGS = {
  defaultGitGenerationModel: "",
  defaultGitGenerationModelSpeed: "standard",
  defaultGitGenerationReasoningEffort: "low",
  defaultModel: "",
  defaultModelSpeed: "standard",
  defaultReasoningEffort: null,
  disabledProviders: [],
  ...decodeSelectedModels({}),
};

describe("model option narrowing", () => {
  test("narrowModelSpeed only honors supported tiers", () => {
    assert.equal(narrowModelSpeed("fast", ["standard", "fast"]), "fast");
    assert.equal(narrowModelSpeed("fast", []), "standard");
    assert.equal(narrowModelSpeed("warp", ["standard", "fast"]), "standard");
  });

  test("narrowReasoningEffort resolves a concrete supported effort", () => {
    const efforts = ["low", "medium", "high"];
    assert.equal(narrowReasoningEffort("high", efforts), "high");
    assert.equal(narrowReasoningEffort("medium", efforts), "medium");
    assert.equal(narrowReasoningEffort(null, efforts), "medium");
    assert.equal(narrowReasoningEffort("bogus", efforts), "medium");
    assert.equal(narrowReasoningEffort("bogus", ["low", "high"]), "low");
    assert.equal(narrowReasoningEffort("high", []), null);
    assert.equal(
      normalizeReasoningEffort(narrowReasoningEffort("medium", efforts)),
      null,
    );
  });

  test("resolveModelOptionCapabilities prefers dynamic option capabilities over static defaults", () => {
    assert.deepEqual(resolveModelOptionCapabilities(undefined), {
      reasoningEfforts: [],
      speedTiers: [],
    });
    assert.deepEqual(
      resolveModelOptionCapabilities({
        id: "sonnet",
        provider: "anthropic",
        reasoningEfforts: ["low", "high"],
        speedTiers: ["standard", "fast"],
      }),
      {
        reasoningEfforts: ["low", "high"],
        speedTiers: ["standard", "fast"],
      },
    );
    const fallback = resolveModelOptionCapabilities({
      id: "sonnet",
      provider: "anthropic",
    });
    assert.ok(fallback.reasoningEfforts.includes("medium"));
    assert.deepEqual(fallback.speedTiers, []);
  });

  test("findModelOption breaks cross-provider ties with preferredProvider and normalizes aliases", () => {
    const options = [
      { id: "shared-model", provider: "openai" },
      { id: "shared-model", provider: "opencode" },
      { id: "opus", provider: "anthropic" },
    ];
    assert.equal(
      findModelOption(options, "shared-model", "opencode")?.provider,
      "opencode",
    );
    assert.equal(findModelOption(options, "shared-model")?.provider, "openai");
    assert.equal(findModelOption(options, "Opus", "anthropic")?.id, "opus");
    assert.equal(findModelOption(options, "missing"), undefined);
  });

  test("narrowModelSelection normalizes aliases, falls back to first option, and handles empty lists", () => {
    const options = [
      {
        id: "sonnet",
        provider: "anthropic",
        reasoningEfforts: ["low", "medium", "high"],
        speedTiers: [],
      },
      {
        id: "gpt-5.4",
        provider: "openai",
        reasoningEfforts: ["low", "high"],
        speedTiers: ["standard", "fast"],
      },
    ];
    const aliased = narrowModelSelection(
      {
        model: "Sonnet",
        modelSpeed: "fast",
        provider: "anthropic",
        reasoningEffort: null,
      },
      options,
    );
    assert.equal(aliased.model, "sonnet");
    assert.equal(aliased.provider, "anthropic");
    assert.equal(aliased.modelSpeed, "standard");
    assert.equal(aliased.reasoningEffort, "medium");

    const fallback = narrowModelSelection(
      {
        model: "gone",
        modelSpeed: "fast",
        provider: "openai",
        reasoningEffort: "max",
      },
      options,
    );
    assert.equal(fallback.model, "sonnet");
    assert.equal(fallback.provider, "anthropic");

    const empty = narrowModelSelection(
      {
        model: "gpt-5.4",
        modelSpeed: "fast",
        provider: "openai",
        reasoningEffort: "high",
      },
      [],
    );
    assert.equal(empty.option, undefined);
    assert.equal(empty.model, "");
    assert.equal(empty.provider, "openai");
  });

  test("narrowModelChoice leaves choice untouched when settings enable no models", () => {
    const choice = {
      model: "gpt-4",
      modelSpeed: "standard",
      provider: "openai",
      reasoningEffort: null,
    };
    assert.deepEqual(narrowModelChoice(choice, DEFAULT_SETTINGS), choice);

    const settings = withSelectedModels(
      withSelectedModels(DEFAULT_SETTINGS, "openai", ["gpt-5.4"]),
      "anthropic",
      ["sonnet", "claude-opus-5-5"],
    );
    assert.deepEqual(
      narrowModelChoice(
        {
          model: "Sonnet",
          modelSpeed: "fast",
          provider: "anthropic",
          reasoningEffort: "high",
        },
        settings,
      ),
      {
        model: "sonnet",
        modelSpeed: "standard",
        provider: "anthropic",
        reasoningEffort: "high",
      },
    );
    assert.equal(
      narrowModelChoice(
        {
          model: "claude-opus-5-5",
          modelSpeed: "fast",
          provider: "anthropic",
          reasoningEffort: "high",
        },
        settings,
      ).modelSpeed,
      "fast",
    );
  });
});
