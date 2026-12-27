// The desktop edge's routes (desktop-host.js) against the route table
// (@dream/protocol/host-routes.js): every route the edge serves is a row of
// the table, or its forwarding of the rest to its host.
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import { EDGE_FORWARD_ROUTE, registerEdgeRoutes } from "./desktop-host.js";

const keyOf = (route) => `${route.method} ${route.path}`;
const rows = Object.values(HOST_ROUTES);

describe("the desktop edge", () => {
  test("serves only rows of the route table, and forwards the rest", () => {
    const app = new Hono();
    registerEdgeRoutes(app, {
      apiToken: "token",
      onEndpointError: () => {},
      resolveEndpoint: async () => null,
      shutdownMessage: "",
    });
    const listed = new Set([...rows.map(keyOf), keyOf(EDGE_FORWARD_ROUTE)]);
    const served = new Set(app.routes.map(keyOf));
    expect([...served].filter((key) => !listed.has(key))).toEqual([]);
    expect(served).toContain(keyOf(HOST_ROUTES.hostShutdown));
    // The token check is one `ALL /api/*` entry; the forwarding is another.
    const catchAll = app.routes.filter(
      (route) => keyOf(route) === keyOf(EDGE_FORWARD_ROUTE),
    );
    expect(catchAll.length).toBeGreaterThanOrEqual(2);
  });
});

test.each([
  true,
  false,
])("blocks retired dispatch before resolving a Host (external %s)", async (external) => {
  const app = new Hono();
  let resolved = false;
  registerEdgeRoutes(app, {
    external,
    apiToken: "token",
    resolveEndpoint: async () => {
      resolved = true;
      return null;
    },
  });
  for (const route of ["projects", "host-socket"])
    expect(
      (
        await app.request(`/api/hosts/box/${route}`, {
          headers: { "x-dream-api-token": "token" },
        })
      ).status,
    ).toBe(404);
  expect(resolved).toBe(false);
});
