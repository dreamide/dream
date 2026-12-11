import { DEFAULT_HOST_SETTINGS } from "@dream/protocol/host-settings.js";
import { expect, test } from "vitest";
import {
  narrowModelChoice,
  resolveRunMcpServers,
  resolveRunRequest,
} from "./run-config.js";

// Two Providers with models enabled: what the Host settings fall back on.
const settings = {
  ...DEFAULT_HOST_SETTINGS,
  anthropicSelectedModels: ["sonnet"],
  defaultModel: "gpt-5.5",
  defaultPermissionMode: "ask",
  changeCheckpoints: false,
  openAiSelectedModels: ["gpt-5.5", "gpt-5.4"],
};

test("a request's own settings run as sent", () => {
  const request = {
    checkpointsEnabled: true,
    model: "some-model-the-host-has-not-enabled",
    modelSpeed: "fast",
    permissionMode: "full-access",
    provider: "grok",
    reasoningEffort: "high",
  };
  const resolved = resolveRunRequest(request, {
    chat: { model: "gpt-5.4", permissionMode: "ask", provider: "openai" },
    settings,
  });
  expect(resolved).toMatchObject(request);
});

test("a request that leaves them out takes its chat's, then its Project's, then the Host's", () => {
  const chat = {
    model: "gpt-5.4",
    modelSpeed: "standard",
    permissionMode: "auto-accept-edits",
    provider: "openai",
    reasoningEffort: "low",
  };
  const project = { model: "sonnet", provider: "anthropic" };

  expect(resolveRunRequest({}, { chat, project, settings })).toMatchObject({
    checkpointsEnabled: false,
    model: "gpt-5.4",
    permissionMode: "auto-accept-edits",
    provider: "openai",
    reasoningEffort: "low",
  });
  expect(
    resolveRunRequest({}, { chat: { model: "" }, project, settings }),
  ).toMatchObject({ model: "sonnet", provider: "anthropic" });
  expect(resolveRunRequest({}, { settings })).toMatchObject({
    model: "gpt-5.5",
    permissionMode: "ask",
    provider: "openai",
  });
});

test("a saved model that is no longer enabled falls back as the renderer's does", () => {
  // The first enabled model, in the Providers' order.
  expect(
    narrowModelChoice(
      {
        model: "gpt-4",
        modelSpeed: "standard",
        provider: "openai",
        reasoningEffort: null,
      },
      settings,
    ),
  ).toMatchObject({ model: "gpt-5.5", provider: "openai" });
  // A disabled Provider's model falls back too.
  expect(
    narrowModelChoice(
      {
        model: "gpt-5.4",
        modelSpeed: "standard",
        provider: "openai",
        reasoningEffort: null,
      },
      { ...settings, disabledProviders: ["openai"] },
    ),
  ).toMatchObject({ model: "sonnet", provider: "anthropic" });
  // A speed the model does not offer is the standard one.
  expect(
    narrowModelChoice(
      {
        model: "sonnet",
        modelSpeed: "fast",
        provider: "anthropic",
        reasoningEffort: null,
      },
      settings,
    ).modelSpeed,
  ).toBe("standard");
  // Nothing enabled: nothing to narrow to.
  const unnarrowed = {
    model: "gpt-4",
    modelSpeed: "standard",
    provider: "openai",
    reasoningEffort: null,
  };
  expect(narrowModelChoice(unnarrowed, DEFAULT_HOST_SETTINGS)).toEqual(
    unnarrowed,
  );
});

test("MCP servers: the request's, else the Host's, for a Provider that takes them", () => {
  const sent = [{ id: "sent" }];
  const hostServers = [{ id: "host" }];
  expect(
    resolveRunMcpServers(
      { mcpServers: sent, provider: "openai" },
      { hostServers },
    ),
  ).toBe(sent);
  expect(resolveRunMcpServers({ provider: "openai" }, { hostServers })).toBe(
    hostServers,
  );
  // Antigravity is given none of the Host's (its `mcp` capability).
  expect(
    resolveRunMcpServers({ provider: "antigravity" }, { hostServers }),
  ).toEqual([]);
});

test("a request naming a Provider, speed or effort but no model has them applied", () => {
  const chat = { model: "gpt-5.4", provider: "openai" };
  expect(
    resolveRunRequest({ provider: "anthropic" }, { chat, settings }),
  ).toMatchObject({ model: "sonnet", provider: "anthropic" });
  expect(
    resolveRunRequest({ reasoningEffort: "high" }, { chat, settings })
      .reasoningEffort,
  ).toBe("high");
});

test("a Grant's ceiling caps the permission mode, whatever asked for it", () => {
  const run = (request, chat) =>
    resolveRunRequest(request, { chat, settings }).permissionMode;
  expect(
    run({ grantCeiling: "auto-accept-edits", permissionMode: "full-access" }),
  ).toBe("auto-accept-edits");
  expect(
    run({ grantCeiling: "auto-accept-edits", permissionMode: "ask" }),
  ).toBe("ask");
  // Nothing asked: the chat's, then the Host's, still under the ceiling.
  expect(run({ grantCeiling: "ask" }, { permissionMode: "full-access" })).toBe(
    "ask",
  );
  // An unknown mode counts as the most.
  expect(run({ grantCeiling: "ask", permissionMode: "everything" })).toBe(
    "ask",
  );
  expect(run({ permissionMode: "full-access" })).toBe("full-access");
});
