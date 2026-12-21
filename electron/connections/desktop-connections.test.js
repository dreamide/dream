// A logical host connection over the SSH route adapter, with a fake SSH host
// manager: the readiness sequence runs over the link, and the pinned host is
// the supervisor's.
import { expect, test, vi } from "vitest";
import { createDesktopHostConnections } from "./desktop-connections.js";

const HOST_A = { hostId: "host_a", fingerprint: "SHA256:a" };

const createFakeSsh = () => {
  const states = new Map();
  return ({ onStatus }) => ({
    connect: async ({ hostId }) => {
      states.set(hostId, "connected");
      return {
        baseUrl: "http://127.0.0.1:5555",
        token: "daemon-token",
        hostProtocolVersion: 1,
        version: "1.2.3",
        ...HOST_A,
      };
    },
    getState: (key) => states.get(key) ?? "idle",
    forwardPort: async () => 6001,
    disconnect: (key) => {
      if (states.get(key) === "connected") {
        states.set(key, "disconnected");
        onStatus({ hostId: key, state: "disconnected" });
      }
    },
    disconnectAll: async () => {},
  });
};

const DEVBOX = [{ id: "ssh:devbox", kind: "ssh", target: "devbox" }];

const catalog = (host, status = 200) =>
  new Response(JSON.stringify({ host: { hostProtocolVersion: 1, ...host } }), {
    status,
  });

test("an SSH route is made ready through the catalog and pins its host", async () => {
  const probes = [];
  const statuses = [];
  const connections = createDesktopHostConnections({
    createSsh: createFakeSsh(),
    fetchImpl: async (url, init) => {
      probes.push({ url, token: init.headers["x-dream-api-token"] });
      return catalog(HOST_A);
    },
    onPrompt: async () => null,
    onStatus: (status) => statuses.push(status),
  });

  const endpoint = await connections.connect({
    hostId: "devbox",
    routes: DEVBOX,
  });

  expect(endpoint).toMatchObject({ ...HOST_A, routeId: "ssh:devbox" });
  expect(probes).toEqual([
    { url: "http://127.0.0.1:5555/api/catalog", token: "daemon-token" },
  ]);
  expect(statuses.at(-1)).toMatchObject({
    hostId: "devbox",
    state: "connected",
    endpoint: { version: "1.2.3" },
  });
  expect(() =>
    connections.connect({
      hostId: "devbox",
      routes: DEVBOX,
      expectedIdentity: { hostId: "host_b", fingerprint: "SHA256:b" },
    }),
  ).toThrow(/pinned to a different host identity/);
  connections.disconnect("devbox");
  expect(connections.getState("devbox")).toBe("idle");
});

test.each([
  "dialing",
  "selected",
])("retiring a %s Relay preserves direct connections and falls back to verified SSH", async (phase) => {
  const opening = Promise.withResolvers();
  const close = vi.fn();
  const link = {
    close,
    endpoint: { ...HOST_A, baseUrl: "http://relay.local" },
    request: async () => catalog(HOST_A),
  };
  const open = vi.fn(() => (phase === "dialing" ? opening.promise : link));
  const connections = createDesktopHostConnections({
    createSsh: createFakeSsh(),
    fetchImpl: async () => catalog(HOST_A),
    relayRoutes: { open },
  });
  try {
    const direct = await connections.connect({
      hostId: "other",
      routes: DEVBOX,
    });
    const dialing = connections.connect({
      hostId: "box",
      routes: [{ id: "relay:box", kind: "relay" }, ...DEVBOX],
    });
    if (phase === "selected") expect((await dialing).routeId).toBe("relay:box");
    else await vi.waitFor(() => expect(open).toHaveBeenCalledOnce());
    connections.retireRelayRoutes();
    expect(connections.getEndpoint("box")).toBeNull();
    opening.resolve(link);
    if (phase === "dialing") expect((await dialing).routeId).toBe("ssh:devbox");
    await vi.waitFor(() =>
      expect(connections.getEndpoint("box")?.routeId).toBe("ssh:devbox"),
    );
    expect(connections.getEndpoint("other")).toBe(direct);
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await connections.disconnectAll();
  }
});

test("an SSH route whose catalog refuses the token is blocked", async () => {
  const connections = createDesktopHostConnections({
    createSsh: createFakeSsh(),
    fetchImpl: async () => catalog(HOST_A, 401),
    onPrompt: async () => null,
  });

  await expect(
    connections.connect({ hostId: "devbox", routes: DEVBOX }),
  ).rejects.toThrow("The route refused catalog access (401).");
  expect(connections.getRouteState("devbox")).toMatchObject({
    state: "failed",
    refusal: "unauthorized",
    routes: [{ routeId: "ssh:devbox", state: "blocked" }],
  });
  connections.disconnect("devbox");
});
