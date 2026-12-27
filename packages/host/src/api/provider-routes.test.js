import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { Hono } from "hono";
import { expect, test, vi } from "vitest";
import { registerProviderRoutes } from "./provider-routes.js";
import {
  fetchOpenCodeGoUsageLimits,
  fetchOpenCodeUsageStats,
} from "./providers/usage-limits.js";

vi.mock("./providers/usage-limits.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchOpenCodeGoUsageLimits: vi.fn(),
  fetchOpenCodeUsageStats: vi.fn(),
}));

test("the plan overview shares Go reads without starting a local statistics scan", async () => {
  const app = new Hono();
  registerProviderRoutes(app);
  const { method, path } = HOST_ROUTES.providerUsageLimits;
  const read = async (options) => {
    const response = await app.request(path, {
      method,
      body: JSON.stringify({ provider: "opencode", ...options }),
    });
    expect(response.status).toBe(200);
    return response.json();
  };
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
  expect(fetchOpenCodeUsageStats).toHaveBeenCalledTimes(1);
});
