import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { Hono } from "hono";
import { expect, test, vi } from "vitest";
import { registerProviderRoutes } from "./provider-routes.js";
import {
  fetchAntigravityUsageLimits,
  fetchOpenCodeGoUsageLimits,
  fetchOpenCodeUsageStats,
} from "./providers/usage-limits.js";

vi.mock("./providers/usage-limits.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAntigravityUsageLimits: vi.fn(),
  fetchOpenCodeGoUsageLimits: vi.fn(),
  fetchOpenCodeUsageStats: vi.fn(),
}));

function usageReader(provider) {
  const app = new Hono();
  registerProviderRoutes(app);
  const { method, path } = HOST_ROUTES.providerUsageLimits;
  return async (options) => {
    const response = await app.request(path, {
      method,
      body: JSON.stringify({ provider, ...options }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
}

test("the plan overview shares Go reads without starting a local statistics scan", async () => {
  const read = usageReader("opencode");
  const plan = {
    status: "ok",
    limits: [{ label: "Go 5h limit", usedPercent: 1 }],
  };
  fetchOpenCodeGoUsageLimits.mockResolvedValue(plan);
  fetchOpenCodeUsageStats.mockResolvedValue({ ...plan, note: "Local usage" });

  const overview = { planOnly: true };
  expect(await Promise.all([read(overview), read(overview)])).toEqual([
    plan,
    plan,
  ]);
  expect(fetchOpenCodeUsageStats).not.toHaveBeenCalled();
  expect(await read()).toMatchObject({ note: "Local usage" });
  expect(await read(overview)).toEqual(plan);
  expect(fetchOpenCodeGoUsageLimits).toHaveBeenCalledTimes(1);
  await read({ ...overview, force: true });
  expect(fetchOpenCodeGoUsageLimits).toHaveBeenCalledTimes(2);
  expect(fetchOpenCodeUsageStats).toHaveBeenCalledTimes(1);
});

test("a manual plan refresh bypasses and updates both Antigravity caches", async () => {
  const read = usageReader("antigravity");
  const first = {
    status: "ok",
    limits: [{ label: "5h limit", usedPercent: 10 }],
  };
  const next = {
    status: "ok",
    limits: [{ label: "5h limit", usedPercent: 20 }],
  };
  fetchAntigravityUsageLimits
    .mockResolvedValueOnce(first)
    .mockResolvedValueOnce(next);
  expect(await read({ planOnly: true })).toEqual(first);
  expect(await read({ planOnly: true, force: true })).toEqual(next);
  expect(await read({ planOnly: true })).toEqual(next);
  expect(await read()).toEqual(next);
  expect(fetchAntigravityUsageLimits).toHaveBeenCalledTimes(2);
});
