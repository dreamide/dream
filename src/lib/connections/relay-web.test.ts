import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RelayMachineInfo } from "@/types/ide";

vi.mock("./platform", () => ({
  getClientPlatform: () => ({ kind: "web", homeLabel: "relay" }),
}));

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
  static instances: FakeWebSocket[] = [];
  readyState = 1;
  url: string;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  send() {}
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

describe("webRelay browser unlock flow", () => {
  const originalFetch = globalThis.fetch;
  const originalWebSocket = globalThis.WebSocket;
  const originalWindow = globalThis.window;

  let fakeWindow: {
    location: { origin: string; pathname: string };
    history: { replaceState: ReturnType<typeof vi.fn> };
    setTimeout: typeof setTimeout;
    clearTimeout: typeof clearTimeout;
  };

  const loadModule = async () => {
    vi.resetModules();
    return import("./relay-web");
  };

  beforeEach(() => {
    FakeWebSocket.instances = [];
    fakeWindow = {
      location: { origin: "https://relay.example.com", pathname: "/" },
      history: {
        replaceState: vi.fn((_state, _title, nextPath: string) => {
          fakeWindow.location.pathname = nextPath;
        }),
      },
      setTimeout: ((...args: Parameters<typeof setTimeout>) =>
        globalThis.setTimeout(...args)) as typeof setTimeout,
      clearTimeout: ((...args: Parameters<typeof clearTimeout>) =>
        globalThis.clearTimeout(...args)) as typeof clearTimeout,
    };
    Object.defineProperty(globalThis, "window", {
      value: fakeWindow,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "WebSocket", {
      value: FakeWebSocket,
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    globalThis.fetch = originalFetch;
    Object.defineProperty(globalThis, "WebSocket", {
      value: originalWebSocket,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "window", {
      value: originalWindow,
      configurable: true,
      writable: true,
    });
  });

  it("boots into locked state when unauthenticated and surfaces 5xx relay outages", async () => {
    const { isWebRelayMode, webRelay } = await loadModule();
    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
      if (String(url) === "/relay/auth/status") {
        return jsonResponse({ authenticated: false });
      }
      throw new Error(`Unexpected fetch: ${String(url)}`);
    }) as typeof fetch;

    await webRelay.bootstrap();

    expect(webRelay.getSnapshot()).toEqual({
      phase: "locked",
      machines: [],
      selectedMachineId: null,
      error: null,
    });
    expect(isWebRelayMode()).toBe(false);
    expect(FakeWebSocket.instances).toHaveLength(0);

    const mod2 = await loadModule();
    globalThis.fetch = vi.fn(async () =>
      jsonResponse({ error: "Bad gateway" }, 502),
    ) as typeof fetch;
    await mod2.webRelay.bootstrap();
    expect(mod2.webRelay.getSnapshot().phase).toBe("locked");
    expect(mod2.webRelay.getSnapshot().error).toContain("502");
  });

  it("preserves /m/:machineId deep links when unlocking and locks cleanly", async () => {
    fakeWindow.location.pathname = "/m/host-2";
    const { isWebRelayMode, webRelay, webRelayFetch } = await loadModule();
    const lockCalls: string[] = [];

    globalThis.fetch = vi.fn(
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
    ) as typeof fetch;

    await webRelay.bootstrap();
    expect(webRelay.getSnapshot().phase).toBe("locked");

    await expect(webRelay.unlock("wrong-key")).rejects.toThrow(
      "Invalid API key.",
    );
    expect(webRelay.getSnapshot().phase).toBe("locked");

    await webRelay.unlock("valid-secret-relay-key-123456");
    expect(webRelay.getSnapshot()).toEqual({
      phase: "unlocked",
      machines: [MACHINE_1, MACHINE_2],
      selectedMachineId: "host-2",
      error: null,
    });
    expect(isWebRelayMode()).toBe(true);
    expect(window.location.pathname).toBe("/m/host-2");
    expect(FakeWebSocket.instances).toHaveLength(1);

    await webRelay.lock();
    expect(lockCalls).toEqual(["/relay/auth/lock"]);
    expect(webRelay.getSnapshot()).toEqual({
      phase: "locked",
      machines: [],
      selectedMachineId: null,
      error: null,
    });
    expect(FakeWebSocket.instances[0]?.readyState).toBe(3);
    expect(window.location.pathname).toBe("/");
    await expect(webRelayFetch("host-2", "/api/catalog")).rejects.toThrow(
      "Relay is locked.",
    );
  });

  it("refuses new tunnels while lock() is in flight and surfaces lock POST failure", async () => {
    const { webRelay, webRelayFetch } = await loadModule();
    let resolveLock!: (res: Response) => void;

    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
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
    }) as typeof fetch;

    await webRelay.bootstrap();
    expect(webRelay.getSnapshot().phase).toBe("unlocked");

    const lockPromise = webRelay.lock();
    // Phase transitions synchronously before the POST resolves.
    expect(webRelay.getSnapshot().phase).toBe("locked");
    await expect(webRelayFetch("host-1", "/api/catalog")).rejects.toThrow(
      "Relay is locked.",
    );

    resolveLock(jsonResponse({ error: "Server error" }, 500));
    await expect(lockPromise).rejects.toThrow("500");
    expect(webRelay.getSnapshot().error).toContain("500");
  });

  it("locks with a session-expired message when presence reconnect sees 401", async () => {
    vi.useFakeTimers();
    const { webRelay } = await loadModule();
    let statusCalls = 0;

    globalThis.fetch = vi.fn(async (url: string | URL | Request) => {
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
    }) as typeof fetch;

    await webRelay.bootstrap();
    expect(webRelay.getSnapshot().phase).toBe("unlocked");
    expect(FakeWebSocket.instances).toHaveLength(1);

    // Simulate server closing presence WS after session revocation.
    FakeWebSocket.instances[0]?.close();
    await vi.advanceTimersByTimeAsync(3_100);

    expect(webRelay.getSnapshot().phase).toBe("locked");
    expect(webRelay.getSnapshot().error).toBe("Relay session expired.");
    expect(FakeWebSocket.instances).toHaveLength(1);
  });
});
