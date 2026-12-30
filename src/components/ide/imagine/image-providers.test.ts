import assert from "node:assert/strict";
import { test } from "vitest";
import {
  type ChatPanelModelOption,
  modelOptionsForProject,
} from "../chat/chat-model-selection";
import { DEFAULT_PROVIDER_MODELS as listings } from "../store/provider-model-state";
import { imageProviders } from "./image-providers";

const option = (
  provider: ChatPanelModelOption["provider"],
  installed = true,
): ChatPanelModelOption => ({
  id: `${provider}-model`,
  installed,
  label: provider,
  provider,
  reasoningEfforts: [],
  speedTiers: [],
});
const collection = {
  standalone: { createdAt: "2026-01-01T00:00:00Z", kind: "dream.image" },
} as const;
const providersOf = (options: ChatPanelModelOption[]) =>
  modelOptionsForProject(options, collection, listings).map(
    ({ provider }) => provider,
  );

test("a collection offers only models whose agents can create images", () => {
  const options = [option("anthropic"), option("openai"), option("grok")];
  assert.deepEqual(providersOf(options), ["openai", "grok"]);
  assert.equal(
    modelOptionsForProject(options, { standalone: null }, listings),
    options,
  );
});

test("a provider that is not installed is offered only when none is", () => {
  assert.deepEqual(providersOf([option("openai", false), option("grok")]), [
    "grok",
  ]);
  assert.deepEqual(providersOf([option("openai", false)]), ["openai"]);
});

test("an account that cannot create images counts over its provider", () => {
  assert.ok(imageProviders(listings).includes("openai"));
  assert.ok(
    !imageProviders({
      ...listings,
      openai: { ...listings.openai, images: false },
    }).includes("openai"),
  );
});
