import { afterEach, describe, expect, it, vi } from "vitest";
import type { RelayMachineInfo } from "@/types/ide";
import { createWebRelay } from "./relay-web";

const MACHINE_1: RelayMachineInfo = {
  id: "host-1",
  name: "dev-box",
  platform: "linux",
  version: "0.0.1",
  publicKey: "pub-1",
  fingerprint: "fp-1",
  online: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
};

const MACHINE_2: RelayMachineInfo = {
  id: "host-2",
  name: "mac-studio",
  platform: "darwin",
  version: "0.0.1",
  publicKey: "pub-2",
  fingerprint: "fp-2",
  online: true,
  createdAt: "2026-01-01T00:00:00.000Z",
  lastSeenAt: "2026-01-01T00:00:00.000Z",
};

class FakeWebSocket {
  readyState = 1;
  url: string;
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
  }

  send(data: string) {
    this.sent.push(data);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
}

const jsonResponse = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });

const makeHarness = ({
  pathname = "/",
  fetchImpl,
  onTunnelClosed,
  onMachineIdentityChanged,
}: {
  pathname?: string;
  fetchImpl: typeof fetch;
  onTunnelClosed?: (hostId: string, error?: Error) => void;
  onMachineIdentityChanged?: (hostId: string) => void;
}) => {
  const loc = { origin: "https://relay.example.com", pathname };
  const sockets: FakeWebSocket[] = [];
  const relay = createWebRelay({
    isWeb: () => true,
    fetchImpl,
    WebSocketImpl: (url) => {
      const ws = new FakeWebSocket(url);
      sockets.push(ws);
      return ws as unknown as WebSocket;
    },
    getLocation: () => loc,
    replacePath: (nextPath) => {
      loc.pathname = nextPath;
    },
    onMachineIdentityChanged,
    onTunnelClosed,
  });
  return { loc, relay, sockets };
};

describe("Browser Host traffic through the connection runtime", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    vi.resetModules();
  });

  const setup = async (paired = false) => {
    vi.useFakeTimers();
    const loc = {
      origin: "https://example.com",
      host: "example.com",
      href: "https://example.com/m/host-2",
      pathname: "/m/host-2",
    };
    vi.stubGlobal(
      "window",
      Object.assign(new EventTarget(), {
        location: loc,
        history: {
          replaceState: (_state: unknown, _name: string, path: string) => {
            loc.pathname = path;
          },
        },
      }),
    );
    vi.stubGlobal(
      "document",
      Object.assign(new EventTarget(), { visibilityState: "visible" }),
    );
    const sockets: FakeWebSocket[] = [];
    vi.stubGlobal(
      "WebSocket",
      class extends FakeWebSocket {
        constructor(url: string) {
          super(url);
          sockets.push(this);
        }
      },
    );
    const direct: string[] = [];
    const transport = vi.fn(async (input: string | Request | URL) => {
      const path = String(input);
      if (path === "/relay/auth/status")
        return paired
          ? new Response(null, { status: 404 })
          : jsonResponse({ authenticated: false }, 401);
      if (path === "/relay/machines")
        return jsonResponse({ machines: [MACHINE_1, MACHINE_2] });
      if (!path.startsWith("/relay/")) direct.push(path);
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal("fetch", transport);
    const { webRelay } = await import("./relay-web");
    const { getClientPlatform } = await import("./platform");
    const { hostFetch, fetchFromHost } = await import("./host-endpoint");
    const { connectionSupervisor } = await import("./runtime");
    const { startConnectionRuntime, connectionRecovery: recovery } =
      await import("./runtime");
    // Stub the tunnel boundary only. The runtime, transport selection and
    // Relay lock transitions are the same as in the browser.
    const tunnel = vi
      .spyOn(webRelay, "fetch")
      .mockImplementation(async () => jsonResponse({ ok: true }));
    const socket = { suspend: vi.fn(), connect: vi.fn() };
    recovery.registerSocket("local", socket);
    const refresh = vi.fn(async () => {
      await hostFetch("local", "/api/catalog");
    });
    recovery.bindWorkspace({
      hosts: () => ["local"],
      isLoaded: () => true,
      reattach: vi.fn(),
      catalogs: { suspend: vi.fn(), resume: vi.fn(), refresh },
    });
    const probeHome = vi.fn(() => hostFetch("local", "/api/remote/session"));
    startConnectionRuntime({ probeHome });
    // Exclude the initial suspension while checking the origin.
    socket.suspend.mockClear();
    const blocked = async () => {
      expect(recovery.canConnect("local")).toBe(false);
      expect(getClientPlatform().canProbeHome).toBe(false);
      expect(getClientPlatform().transport.canReach("local")).toBe(false);
      const traffic = () => ({
        probes: probeHome.mock.calls.length,
        refreshes: refresh.mock.calls.length,
        connections: socket.connect.mock.calls.length,
        requests: tunnel.mock.calls.length,
        sockets: sockets.length,
      });
      const before = traffic();
      await recovery.resume({ reason: "online", hiddenMs: 0 });
      await recovery.resume({ reason: "foreground", hiddenMs: 60_000 });
      await recovery.replace("local");
      const connection = connectionSupervisor.get("local");
      await expect(hostFetch("local", "/api/catalog")).rejects.toThrow();
      await expect(fetchFromHost("local", "/api/chat/stream")).rejects.toThrow(
        /Unlock Relay/,
      );
      expect(connectionSupervisor.get("local")).toBe(connection);
      expect(() =>
        getClientPlatform().transport.openSocket(
          "local",
          "/api/socket",
          "ticket",
        ),
      ).toThrow();
      expect(traffic()).toEqual(before);
      expect(direct).toEqual([]);
    };
    return {
      webRelay,
      getClientPlatform,
      recovery,
      tunnel,
      direct,
      sockets,
      blocked,
      socket,
    };
  };

  it("pauses traffic while checking, locked or expired and resumes the same machine over Relay", async () => {
    const {
      webRelay,
      getClientPlatform,
      recovery,
      tunnel,
      direct,
      sockets,
      blocked,
      socket,
    } = await setup();
    try {
      await blocked();
      await webRelay.bootstrap();
      await blocked();
      await webRelay.unlock("key");
      await vi.advanceTimersByTimeAsync(0);
      const workspace = getClientPlatform().workspace;
      expect(getClientPlatform().homeRoute).toMatchObject({
        kind: "relay",
        machineId: "host-2",
      });
      expect(tunnel.mock.calls.map((call) => call[1])).toEqual([
        "/api/remote/session",
        "/api/catalog",
      ]);
      expect(socket.connect).toHaveBeenCalled();
      const platformSocket = () =>
        getClientPlatform().transport.openSocket(
          "local",
          "/api/host-socket",
          "ticket",
        );
      platformSocket();
      expect(sockets.at(-1)?.url).toBe(
        "wss://example.com/relay/ws/client/host-2",
      );
      sockets[0].close();
      await vi.advanceTimersByTimeAsync(3100);
      expect(webRelay.getSnapshot().phase).toBe("locked");
      expect(socket.suspend).toHaveBeenCalled();
      expect(getClientPlatform().workspace).toBe(workspace);
      await blocked();
      await webRelay.unlock("key");
      await vi.advanceTimersByTimeAsync(0);
      expect(tunnel).toHaveBeenCalledTimes(4);
      platformSocket();
      expect(sockets.at(-1)?.url).toBe(
        "wss://example.com/relay/ws/client/host-2",
      );
      expect(getClientPlatform().workspace).toBe(workspace);
      const lock = webRelay.lock();
      await blocked();
      await lock;
      expect(direct).toEqual([]);
    } finally {
      recovery.dispose();
    }
  });
  it("tracks presence independently for each observed machine", async () => {
    const { webRelay, recovery, sockets, socket } = await setup();
    const other = { connect: vi.fn(), suspend: vi.fn() };
    recovery.registerSocket("host-1", other);
    try {
      await webRelay.bootstrap();
      await webRelay.unlock("key");
      await vi.advanceTimersByTimeAsync(0);
      const presence = (online: boolean) =>
        sockets[0].onmessage?.({
          data: JSON.stringify({
            t: "machine_status",
            machineId: "host-1",
            online,
          }),
        });
      expect(other.connect).toHaveBeenCalledOnce();
      presence(false);
      expect(recovery.canConnect("host-1")).toBe(false);
      expect(recovery.canConnect("local")).toBe(true);
      expect(other.suspend).toHaveBeenCalledOnce();
      expect(socket.suspend).not.toHaveBeenCalled();
      presence(true);
      expect(other.connect).toHaveBeenCalledTimes(2);
      expect(socket.connect).toHaveBeenCalledOnce();
    } finally {
      recovery.dispose();
    }
  });

  it("allows direct HTTP and sockets after paired-origin detection", async () => {
    const {
      webRelay,
      getClientPlatform,
      recovery,
      tunnel,
      direct,
      sockets,
      blocked,
    } = await setup(true);
    try {
      await blocked();
      await webRelay.bootstrap();
      await vi.advanceTimersByTimeAsync(0);
      expect(getClientPlatform().webMode).toBe("paired-origin");
      expect(recovery.canConnect("desktop-only")).toBe(false);
      expect(direct).toEqual(["/api/remote/session", "/api/catalog"]);
      getClientPlatform().transport.openSocket(
        "local",
        "/api/socket",
        "ticket",
      );
      expect(sockets[0].url).toBe("wss://example.com/api/socket?ticket=ticket");
      expect(tunnel).not.toHaveBeenCalled();
    } finally {
      recovery.dispose();
    }
  });
});

describe("createWebRelay browser unlock & tunnel adapter", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("boots into locked state when unauthenticated and surfaces 5xx relay outages", async () => {
    const { relay, sockets } = makeHarness({
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        if (String(url) === "/relay/auth/status") {
          return jsonResponse({ authenticated: false });
        }
        throw new Error(`Unexpected fetch: ${String(url)}`);
      }) as typeof fetch,
    });

    await relay.bootstrap();

    expect(relay.getSnapshot()).toEqual({
      phase: "locked",
      machines: [],
      selectedMachineId: null,
      error: null,
    });
    expect(relay.isUnlocked()).toBe(false);
    expect(sockets).toHaveLength(0);

    const outage = makeHarness({
      fetchImpl: vi.fn(async () =>
        jsonResponse({ error: "Bad gateway" }, 502),
      ) as typeof fetch,
    });
    await outage.relay.bootstrap();
    expect(outage.relay.getSnapshot().phase).toBe("locked");
    expect(outage.relay.getSnapshot().error).toContain("502");
  });

  it("keeps the gate closed on a malformed Relay status", async () => {
    const { relay } = makeHarness({
      fetchImpl: async () => jsonResponse({ error: "unexpected response" }),
    });
    await relay.bootstrap();
    expect(relay.getSnapshot().phase).toBe("locked");
  });

  it("preserves /m/:machineId deep links when unlocking and locks cleanly", async () => {
    const lockCalls: string[] = [];
    const { loc, relay, sockets } = makeHarness({
      pathname: "/m/host-2",
      fetchImpl: vi.fn(
        async (url: string | URL | Request, init?: RequestInit) => {
          const path = String(url);
          if (path === "/relay/auth/status") {
            return jsonResponse({ authenticated: false });
          }
          if (path === "/relay/auth/unlock") {
            const parsed = JSON.parse(String(init?.body ?? "{}"));
            if (parsed.key !== "valid-secret-relay-key-123456") {
              return jsonResponse({ error: "Invalid API key." }, 401);
            }
            return jsonResponse({ ok: true });
          }
          if (path === "/relay/machines") {
            return jsonResponse({ machines: [MACHINE_1, MACHINE_2] });
          }
          if (path === "/relay/auth/lock") {
            lockCalls.push(path);
            return jsonResponse({ ok: true });
          }
          throw new Error(`Unexpected fetch: ${path}`);
        },
      ) as typeof fetch,
    });

    await relay.bootstrap();
    expect(relay.getSnapshot().phase).toBe("locked");

    await expect(relay.unlock("wrong-key")).rejects.toThrow("Invalid API key.");
    expect(relay.getSnapshot().phase).toBe("locked");

    await relay.unlock("valid-secret-relay-key-123456");
    expect(relay.getSnapshot()).toEqual({
      phase: "unlocked",
      machines: [MACHINE_1, MACHINE_2],
      selectedMachineId: "host-2",
      error: null,
    });
    expect(relay.isUnlocked()).toBe(true);
    expect(relay.selectedMachine()?.id).toBe("host-2");
    expect(loc.pathname).toBe("/m/host-2");
    expect(sockets).toHaveLength(1);

    await relay.lock();
    expect(lockCalls).toEqual(["/relay/auth/lock"]);
    expect(relay.getSnapshot()).toEqual({
      phase: "locked",
      machines: [],
      selectedMachineId: null,
      error: null,
    });
    expect(sockets[0]?.readyState).toBe(3);
    expect(loc.pathname).toBe("/");
    await expect(relay.fetch("host-2", "/api/catalog")).rejects.toThrow(
      "Relay is locked.",
    );
  });

  it("refuses new tunnels while lock() is in flight and surfaces lock POST failure", async () => {
    let resolveLock!: (res: Response) => void;
    const { relay } = makeHarness({
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const path = String(url);
        if (path === "/relay/auth/status") {
          return jsonResponse({ authenticated: true });
        }
        if (path === "/relay/machines") {
          return jsonResponse({ machines: [MACHINE_1] });
        }
        if (path === "/relay/auth/lock") {
          return new Promise<Response>((resolve) => {
            resolveLock = resolve;
          });
        }
        throw new Error(`Unexpected fetch: ${path}`);
      }) as typeof fetch,
    });

    await relay.bootstrap();
    expect(relay.getSnapshot().phase).toBe("unlocked");

    const lockPromise = relay.lock();
    expect(relay.getSnapshot().phase).toBe("locked");
    await expect(relay.fetch("host-1", "/api/catalog")).rejects.toThrow(
      "Relay is locked.",
    );

    resolveLock(jsonResponse({ error: "Server error" }, 500));
    await expect(lockPromise).rejects.toThrow("500");
    expect(relay.getSnapshot().error).toContain("500");
  });

  it("locks with a session-expired message when presence reconnect sees 401", async () => {
    vi.useFakeTimers();
    let statusCalls = 0;
    const { relay, sockets } = makeHarness({
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const path = String(url);
        if (path === "/relay/auth/status") {
          statusCalls += 1;
          return statusCalls === 1
            ? jsonResponse({ authenticated: true })
            : jsonResponse({ error: "Unauthorized" }, 401);
        }
        if (path === "/relay/machines") {
          return jsonResponse({ machines: [MACHINE_1] });
        }
        throw new Error(`Unexpected fetch: ${path}`);
      }) as typeof fetch,
    });

    await relay.bootstrap();
    expect(relay.getSnapshot().phase).toBe("unlocked");
    expect(sockets).toHaveLength(1);

    sockets[0]?.close();
    await vi.advanceTimersByTimeAsync(3_100);

    expect(relay.getSnapshot().phase).toBe("locked");
    expect(relay.getSnapshot().error).toBe("Relay session expired.");
    expect(sockets).toHaveLength(1);
  });

  it("notifies onTunnelClosed when a machine tunnel drops", async () => {
    const closed: Array<[string, string | undefined]> = [];
    const { relay, sockets } = makeHarness({
      onTunnelClosed: (hostId, err) => closed.push([hostId, err?.message]),
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const path = String(url);
        if (path === "/relay/auth/status") {
          return jsonResponse({ authenticated: true });
        }
        if (path === "/relay/machines") {
          return jsonResponse({ machines: [MACHINE_1] });
        }
        throw new Error(`Unexpected fetch: ${path}`);
      }) as typeof fetch,
    });

    await relay.bootstrap();
    const sock = relay.openSocket("local", "/api/host-socket", "ticket-123");
    expect(sock.readyState).toBe(0);
    // sockets[0] is presence, sockets[1] is the machine tunnel.
    expect(sockets).toHaveLength(2);
    expect(sockets[1]?.url).toContain("/relay/ws/client/host-1");

    sockets[1]?.close();
    expect(closed).toEqual([["local", "Relay connection closed."]]);
  });

  it("reports phase=unavailable on paired-origin SPA HTML or 404 without locking out", async () => {
    const htmlOrigin = makeHarness({
      fetchImpl: vi.fn(
        async () =>
          new Response("<!doctype html><html></html>", {
            headers: { "content-type": "text/html; charset=utf-8" },
            status: 200,
          }),
      ) as typeof fetch,
    });
    await htmlOrigin.relay.bootstrap();
    expect(htmlOrigin.relay.getSnapshot().phase).toBe("unavailable");

    const untypedOrigin = makeHarness({
      fetchImpl: async () => new Response("<!doctype html><html></html>"),
    });
    await untypedOrigin.relay.bootstrap();
    expect(untypedOrigin.relay.getSnapshot().phase).toBe("unavailable");

    const notFoundOrigin = makeHarness({
      fetchImpl: vi.fn(
        async () => new Response("Not Found", { status: 404 }),
      ) as typeof fetch,
    });
    await notFoundOrigin.relay.bootstrap();
    expect(notFoundOrigin.relay.getSnapshot().phase).toBe("unavailable");
  });

  it("does not fire onTunnelClosed on intentional lock() and notifies on host key rotation", async () => {
    const closed: string[] = [];
    const rotated: string[] = [];
    const { relay, sockets } = makeHarness({
      onMachineIdentityChanged: (hostId) => rotated.push(hostId),
      onTunnelClosed: (hostId) => closed.push(hostId),
      fetchImpl: vi.fn(async (url: string | URL | Request) => {
        const path = String(url);
        if (path === "/relay/auth/status") {
          return jsonResponse({ authenticated: true });
        }
        if (path === "/relay/machines") {
          return jsonResponse({ machines: [MACHINE_1] });
        }
        if (path === "/relay/auth/lock") {
          return jsonResponse({ ok: true });
        }
        throw new Error(`Unexpected fetch: ${path}`);
      }) as typeof fetch,
    });

    await relay.bootstrap();
    relay.openSocket("local", "/api/host-socket", "ticket-1");
    expect(sockets).toHaveLength(2);

    // Presence delivers a rotated key for the selected machine.
    sockets[0]?.onmessage?.({
      data: JSON.stringify({
        t: "machines",
        machines: [
          { ...MACHINE_1, fingerprint: "fp-rotated", publicKey: "pub-rotated" },
        ],
      }),
    });
    expect(rotated).toEqual(["local"]);

    await relay.lock();
    expect(closed).toEqual([]);
  });
});
