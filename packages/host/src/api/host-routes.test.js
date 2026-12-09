// The route table (@dream/protocol/host-routes.js) against what the host's two
// listeners actually register (the desktop edge's are held to it in
// electron/desktop-edge.test.js), built from the same route assembly the host
// starts with (services are fakes and never called: this checks
// registration, not request handling), and the remote route policy read
// from it.

import { HOST_ROUTES, routePath } from "@dream/protocol/host-routes.js";
import { Hono } from "hono";
import { describe, expect, test } from "vitest";
import {
  assertRoutePolicy,
  PUBLIC_REMOTE_ROUTES,
  REMOTE_ROUTE_POLICY,
  requiredScope,
} from "../host/auth/route-policy.js";
import { createRelayApiApp, registerHostRoutes } from "./app.js";
import { HUB_OPERATIONS } from "./hub/operations.js";
import { createRemoteApiApp } from "./remote-app.js";
import { grantRefusal } from "./shared/grant-guard.js";

// Every optional service present, so every conditional route is registered.
const services = {
  auth: {},
  bots: {},
  botSchedules: {},
  catalog: { bots: {} },
  delegation: { handle: () => new Response(null) },
  getHostDescriptor: () => ({}),
  getHostInfo: () => ({}),
  hostSettings: {},
  hub: {},
  hostSocket: { socket: {}, tickets: {} },
  onShutdownRequest: () => {},
  remoteAccess: {},
  resolveRemoteHost: () => null,
  scheduler: {},
  terminals: { detectShells: () => [], sessions: {} },
};

const keyOf = (route) => `${route.method} ${route.path}`;

/** `METHOD path` of each route `app` registers, besides its middleware. */
const registered = (app, middlewarePaths = []) =>
  new Set(
    app.routes
      .filter(
        (route) =>
          !(route.method === "ALL" && middlewarePaths.includes(route.path)),
      )
      .map(keyOf),
  );

const localRoutes = () => {
  const app = new Hono();
  registerHostRoutes(app, services, { mode: "local" });
  return registered(app);
};

// The remote listener as the host builds it, middleware and the startup
// policy check (assertRoutePolicy) included.
const remoteRoutes = () =>
  registered(
    createRemoteApiApp(services, {
      origins: () => ["https://host.example"],
      trustForwardedHost: false,
    }),
    ["/*", "/api/*"],
  );

// The E2EE relay app as the host builds it, with assertRoutePolicy included.
const relayRoutes = () =>
  registered(createRelayApiApp(services), ["/*", "/api/*"]);

const rows = Object.values(HOST_ROUTES);
const keysWhere = (keep) => rows.filter(keep).map(keyOf).sort();

describe("the route table", () => {
  test("lists every route either listener registers", () => {
    const listed = new Set(rows.map(keyOf));
    const unlisted = [...localRoutes(), ...remoteRoutes()].filter(
      (key) => !listed.has(key),
    );
    expect(unlisted).toEqual([]);
  });

  test("lists no route that no listener registers", () => {
    const served = new Set([...localRoutes(), ...remoteRoutes()]);
    const unserved = rows.map(keyOf).filter((key) => !served.has(key));
    expect(unserved).toEqual([]);
  });

  test("lists each method and path once", () => {
    const keys = rows.map(keyOf);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("the local listener serves every route but the public ones", () => {
    expect([...localRoutes()].sort()).toEqual(
      keysWhere((route) => route.remote !== "public"),
    );
  });

  test("the remote listener serves every route but the local-only ones", () => {
    expect([...remoteRoutes()].sort()).toEqual(
      keysWhere((route) => route.remote !== "local"),
    );
  });

  test("the relay app serves remote-scoped routes only, omitting local-only and public pairing routes", () => {
    expect([...relayRoutes()].sort()).toEqual(
      keysWhere(
        (route) => route.remote !== "local" && route.remote !== "public",
      ),
    );
  });

  test("the relay app tracks request activity and attaches LOCAL_PRINCIPAL with its Grant", async () => {
    let begun = 0;
    let ended = 0;
    const app = createRelayApiApp({
      ...services,
      activity: {
        begin: () => {
          begun += 1;
        },
        end: () => {
          ended += 1;
        },
      },
      hostSettings: {
        read: async ({ secrets }) => ({ secrets }),
      },
    });
    const res = await app.request(HOST_ROUTES.hostSettings.path, {
      body: "{}",
      headers: { "content-type": "application/json" },
      method: HOST_ROUTES.hostSettings.method,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ secrets: true });
    expect(begun).toBe(1);
    expect(ended).toBe(1);
  });

  test("the remote listener enforces device-session scopes and hides local-only routes", async () => {
    const app = createRemoteApiApp(
      {
        ...services,
        auth: {
          allowsOrigin: async () => false,
          authenticate: async (cred) =>
            cred === "sess-view"
              ? { kind: "session", scopes: ["view"], sessionId: "s1" }
              : null,
          track: () => () => {},
        },
        hostSettings: {
          read: async ({ secrets }) => ({ secrets }),
        },
      },
      {
        origins: () => ["https://host.example"],
        trustForwardedHost: false,
      },
    );
    const headers = {
      authorization: "Bearer sess-view",
      "content-type": "application/json",
      host: "host.example",
    };

    // Allowed view route succeeds and cannot read secrets.
    const allowed = await app.request(HOST_ROUTES.hostSettings.path, {
      body: "{}",
      headers,
      method: HOST_ROUTES.hostSettings.method,
    });
    expect(allowed.status).toBe(200);
    expect(await allowed.json()).toEqual({ secrets: false });

    // Manage route is refused with device-specific 403 wording.
    const forbidden = await app.request(HOST_ROUTES.updateHostSettings.path, {
      body: "{}",
      headers,
      method: HOST_ROUTES.updateHostSettings.method,
    });
    expect(forbidden.status).toBe(403);
    expect(await forbidden.text()).toContain("This device's access");

    // Local-only route is hidden with 404.
    const hidden = await app.request(HOST_ROUTES.hostInfo.path, {
      headers,
      method: HOST_ROUTES.hostInfo.method,
    });
    expect(hidden.status).toBe(404);
  });
});

describe("the remote route policy", () => {
  test("gives each row with a scope that scope, and makes the public rows public", () => {
    expect(Object.keys(REMOTE_ROUTE_POLICY).sort()).toEqual(
      keysWhere((route) =>
        ["view", "operate", "manage"].includes(route.remote),
      ),
    );
    expect([...PUBLIC_REMOTE_ROUTES].sort()).toEqual(
      keysWhere((route) => route.remote === "public"),
    );
    for (const route of rows) {
      if (route.remoteViewActions || !(keyOf(route) in REMOTE_ROUTE_POLICY))
        continue;
      expect(REMOTE_ROUTE_POLICY[keyOf(route)]).toBe(route.remote);
    }
  });

  /** A remote request as requiredScope reads it. */
  const request = (method, path, body = null) => ({
    req: { json: async () => body, method, path },
  });

  test("matches a path's parameters and treats HEAD as GET", async () => {
    const stream = routePath(HOST_ROUTES.chatStream, { chatId: "a b" });
    expect(stream).toBe("/api/chat/a%20b/stream");
    expect(await requiredScope(request("GET", stream))).toBe("view");
    expect(await requiredScope(request("HEAD", stream))).toBe("view");
    expect(await requiredScope(request("POST", stream))).toBeNull();
  });

  test("needs no scope it does not list: local-only, public and unknown routes", async () => {
    const { hostInfo, remoteAccessEnable, remotePairCode } = HOST_ROUTES;
    for (const route of [hostInfo, remoteAccessEnable, remotePairCode]) {
      expect(await requiredScope(request(route.method, route.path))).toBeNull();
    }
    expect(await requiredScope(request("POST", "/api/unknown"))).toBeNull();
  });

  test("asks only view of a pull request action that reads", async () => {
    const { method, path } = HOST_ROUTES.codePullRequests;
    const scopeFor = (body) => requiredScope(request(method, path, body));
    expect(await scopeFor({ action: "list" })).toBe("view");
    expect(await scopeFor({ action: "mergeInfo" })).toBe("view");
    expect(await scopeFor({ action: "merge" })).toBe("operate");
    expect(await scopeFor(null)).toBe("operate");
  });

  test("refuses to start a remote listener serving a route it does not list", () => {
    const unlisted = new Hono();
    unlisted.post("/api/unlisted", (c) => c.text(""));
    expect(() => assertRoutePolicy(unlisted, { middlewarePaths: [] })).toThrow(
      "POST /api/unlisted",
    );

    const localOnly = new Hono();
    localOnly.get(HOST_ROUTES.hostInfo.path, (c) => c.text(""));
    expect(() => assertRoutePolicy(localOnly, { middlewarePaths: [] })).toThrow(
      "GET /api/host-info",
    );
  });
});

describe("an App token's Grant", () => {
  /** An App token with every scope, reaching `reach`. */
  const token = (reach) => ({
    ceiling: null,
    kind: "app",
    origins: [],
    reach,
    scopes: ["view", "operate", "manage"],
    tokenId: "t",
  });

  /** A request for `route`, its parameters filled in, as the guard reads it. */
  const requestFor = (route) => {
    const path = route.path.replace(/:[A-Za-z]+/g, "p");
    return {
      req: {
        header: () => undefined,
        json: async () => ({}),
        method: route.method,
        path,
      },
      text: (body, status) => ({ body, status }),
    };
  };

  test("lets a partial reach use the Hub API's routes and no other", async () => {
    for (const reach of [
      { mode: "own" },
      { mode: "projects", projectIds: ["a"] },
    ]) {
      for (const route of rows) {
        const refusal = await grantRefusal(requestFor(route), token(reach));
        const key = keyOf(route);
        if (route.remote === "local" || route.remote === "public") {
          // Not a route a token may use: it does not exist to one.
          expect(refusal?.status, key).toBe(404);
        } else if (route.hub) {
          expect(refusal, key).toBeNull();
        } else {
          expect(refusal?.status, key).toBe(403);
        }
      }
    }
  });

  test("lets a reach of every Project use every route its scopes allow", async () => {
    for (const route of rows) {
      const refusal = await grantRefusal(
        requestFor(route),
        token({ mode: "all" }),
      );
      expect(refusal?.status ?? null, keyOf(route)).toBe(
        route.remote === "local" || route.remote === "public" ? 404 : null,
      );
    }
  });

  test("names, for each Hub API operation, what it reaches", () => {
    const known = [
      "host",
      "every",
      "list",
      "create",
      "start",
      "project",
      "chat",
      "run",
      "approval",
    ];
    for (const operation of HUB_OPERATIONS) {
      expect(known, operation.name).toContain(operation.reach);
      expect(HOST_ROUTES[operation.route]?.hub, operation.name).toBe(true);
    }
    // And every Hub API route is an operation's.
    const routed = new Set(HUB_OPERATIONS.map((operation) => operation.route));
    const unrouted = Object.entries(HOST_ROUTES)
      .filter(([name, route]) => route.hub && !routed.has(name))
      .map(([name]) => name);
    // But the MCP binding's, which serves every Operation offered over MCP.
    expect(unrouted).toEqual(["hubMcp", "hubMcpStream"]);
  });
});
