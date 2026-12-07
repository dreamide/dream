// Dream Relay HTTP + WebSocket server.
//
// Provides:
//   - Account auth (email/password + device-code login for desktop & CLI)
//   - Machine directory with live online status
//   - Zero-knowledge E2EE WebSocket relay (/relay/ws/host, /relay/ws/client/:id)
//   - Real-time presence stream (/relay/ws/events)
//   - Optional static hosting of Dream's built web client (dist/)

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { serve } from "@hono/node-server";
import { Hono } from "hono";
import sirv from "sirv";
import { WebSocketServer } from "ws";
import { z } from "zod";
import { createRelayHub } from "./hub.js";
import { createRelayStore } from "./store.js";

const SESSION_COOKIE = "dream_relay_session";

const registerSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8).max(200),
  name: z.string().max(80).optional(),
  label: z.string().max(80).optional(),
});

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1).max(200),
  label: z.string().max(80).optional(),
});

const deviceStartSchema = z.object({
  label: z.string().max(80).optional(),
});

const deviceApproveSchema = z.object({
  userCode: z.string().min(1).max(32),
});

const devicePollSchema = z.object({
  deviceCode: z.string().min(1).max(200),
});

const registerMachineSchema = z.object({
  machineId: z.string().min(1).max(128),
  name: z.string().min(1).max(80),
  platform: z.string().min(1).max(40),
  publicKey: z.string().min(1).max(512),
  fingerprint: z.string().min(1).max(256),
  version: z.string().max(64).nullable().optional(),
});

const renameMachineSchema = z.object({
  name: z.string().min(1).max(80),
});

/** @param {string | undefined} cookieHeader @param {string} name */
const readCookie = (cookieHeader, name) => {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx < 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return part.slice(idx + 1).trim();
      }
    }
  }
  return null;
};

/** @param {import("node:http").IncomingHttpHeaders} headers */
const readAuthTokenFromHeaders = (headers) => {
  const auth = headers.authorization;
  if (typeof auth === "string" && auth.startsWith("Bearer ")) {
    return auth.slice(7).trim() || null;
  }
  return readCookie(
    typeof headers.cookie === "string" ? headers.cookie : undefined,
    SESSION_COOKIE,
  );
};

/** @param {import("hono").Context} c */
const readAuthToken = (c) => {
  const auth = c.req.header("authorization");
  if (auth?.startsWith("Bearer ")) {
    return auth.slice(7).trim() || null;
  }
  return readCookie(c.req.header("cookie"), SESSION_COOKIE);
};

/** @param {string} token @param {boolean} secure */
const buildSessionCookie = (token, secure) => {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${90 * 24 * 60 * 60}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
};

const clearSessionCookie = (/** @type {boolean} */ secure) => {
  const parts = [
    `${SESSION_COOKIE}=`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    "Max-Age=0",
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
};

/** @param {import("hono").Context} c */
const isSecureRequest = (c) => {
  const proto = c.req.header("x-forwarded-proto");
  if (proto) return proto.split(",")[0].trim() === "https";
  return c.req.url.startsWith("https://");
};

/**
 * Starts the Dream Relay server.
 *
 * @param {{
 *   port?: number,
 *   host?: string,
 *   dbPath?: string,
 *   clientDir?: string | null,
 *   publicOrigin?: string | null,
 * }} [options]
 */
export async function startRelayServer({
  port = 4100,
  host = "127.0.0.1",
  dbPath = ":memory:",
  clientDir = null,
  publicOrigin = null,
} = {}) {
  const store = createRelayStore(dbPath);
  const hub = createRelayHub({
    onTouchMachine: (machineId) => store.touchMachine(machineId),
    listMachinesForUser: (userId) => store.listMachines(userId),
  });

  const app = new Hono();

  const parseJson = async (
    /** @type {import("hono").Context} */ c,
    /** @type {import("zod").ZodType} */ schema,
  ) => {
    let raw;
    try {
      raw = await c.req.json();
    } catch {
      return { error: c.json({ error: "Invalid JSON body." }, 400) };
    }
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      return {
        error: c.json(
          { error: parsed.error.issues[0]?.message ?? "Invalid request." },
          400,
        ),
      };
    }
    return { data: parsed.data };
  };

  const requireUser = (/** @type {import("hono").Context} */ c) => {
    const token = readAuthToken(c);
    const verified = store.verifySession(token);
    if (!verified) return null;
    return { ...verified, token };
  };

  app.get("/relay/health", (c) => c.json({ ok: true, mode: "relay" }));

  // ── Auth ──────────────────────────────────────────────────────────────
  app.post("/relay/auth/register", async (c) => {
    const parsed = await parseJson(c, registerSchema);
    if (parsed.error) return parsed.error;
    const result = store.registerUser(parsed.data);
    if ("error" in result) {
      return c.json(
        { error: result.error },
        /** @type {any} */ (result.status),
      );
    }
    c.header(
      "Set-Cookie",
      buildSessionCookie(result.session.token, isSecureRequest(c)),
    );
    return c.json({ user: result.user, token: result.session.token }, 201);
  });

  app.post("/relay/auth/login", async (c) => {
    const parsed = await parseJson(c, loginSchema);
    if (parsed.error) return parsed.error;
    const result = store.authenticateUser(parsed.data);
    if ("error" in result) {
      return c.json(
        { error: result.error },
        /** @type {any} */ (result.status),
      );
    }
    c.header(
      "Set-Cookie",
      buildSessionCookie(result.session.token, isSecureRequest(c)),
    );
    return c.json({ user: result.user, token: result.session.token });
  });

  app.post("/relay/auth/logout", (c) => {
    const token = readAuthToken(c);
    if (token) store.revokeSession(token);
    c.header("Set-Cookie", clearSessionCookie(isSecureRequest(c)));
    return c.json({ ok: true });
  });

  app.get("/relay/auth/me", (c) => {
    const auth = requireUser(c);
    if (!auth) return c.json({ error: "Not signed in." }, 401);
    return c.json({ user: auth.user });
  });

  app.post("/relay/auth/device/start", async (c) => {
    const parsed = await parseJson(c, deviceStartSchema);
    if (parsed.error) return parsed.error;
    const started = store.startDeviceLogin(parsed.data);
    const origin =
      publicOrigin ||
      `${isSecureRequest(c) ? "https" : "http"}://${c.req.header("host") ?? `${host}:${port}`}`;
    return c.json({
      deviceCode: started.deviceCode,
      userCode: started.userCode,
      verificationUrl: `${origin}/device?code=${encodeURIComponent(started.userCode)}`,
      expiresAt: started.expiresAt,
      intervalMs: 1500,
    });
  });

  app.post("/relay/auth/device/approve", async (c) => {
    const auth = requireUser(c);
    if (!auth) return c.json({ error: "Sign in first." }, 401);
    const parsed = await parseJson(c, deviceApproveSchema);
    if (parsed.error) return parsed.error;
    const result = store.approveDeviceLogin(auth.user.id, parsed.data.userCode);
    if ("error" in result) {
      return c.json(
        { error: result.error },
        /** @type {any} */ (result.status),
      );
    }
    return c.json(result);
  });

  app.post("/relay/auth/device/poll", async (c) => {
    const parsed = await parseJson(c, devicePollSchema);
    if (parsed.error) return parsed.error;
    const result = store.pollDeviceLogin(parsed.data.deviceCode);
    if (result.status === "expired") {
      return c.json({ status: "expired" }, 410);
    }
    return c.json(result);
  });

  // ── Machines ──────────────────────────────────────────────────────────
  app.get("/relay/machines", (c) => {
    const auth = requireUser(c);
    if (!auth) return c.json({ error: "Not signed in." }, 401);
    const machines = store.listMachines(auth.user.id).map((m) => ({
      ...m,
      online: hub.isMachineOnline(m.id),
    }));
    return c.json({ machines });
  });

  app.post("/relay/machines/register", async (c) => {
    const auth = requireUser(c);
    if (!auth) return c.json({ error: "Not signed in." }, 401);
    const parsed = await parseJson(c, registerMachineSchema);
    if (parsed.error) return parsed.error;
    const result = store.registerMachine({
      userId: auth.user.id,
      ...parsed.data,
    });
    if ("error" in result) {
      return c.json(
        { error: result.error },
        /** @type {any} */ (result.status),
      );
    }
    hub.notifyMachinesChanged(auth.user.id);
    return c.json({
      machine: {
        ...result.machine,
        online: hub.isMachineOnline(result.machine.id),
      },
      machineToken: result.machineToken,
    });
  });

  app.patch("/relay/machines/:machineId", async (c) => {
    const auth = requireUser(c);
    if (!auth) return c.json({ error: "Not signed in." }, 401);
    const parsed = await parseJson(c, renameMachineSchema);
    if (parsed.error) return parsed.error;
    const updated = store.renameMachine(
      c.req.param("machineId"),
      auth.user.id,
      parsed.data.name,
    );
    if (!updated) return c.json({ error: "Machine not found." }, 404);
    hub.notifyMachinesChanged(auth.user.id);
    return c.json({
      machine: { ...updated, online: hub.isMachineOnline(updated.id) },
    });
  });

  app.delete("/relay/machines/:machineId", (c) => {
    const auth = requireUser(c);
    if (!auth) return c.json({ error: "Not signed in." }, 401);
    const machineId = c.req.param("machineId");
    const removed = store.deleteMachine(machineId, auth.user.id);
    if (!removed) return c.json({ error: "Machine not found." }, 404);
    hub.disconnectMachine(machineId);
    hub.notifyMachinesChanged(auth.user.id);
    return c.json({ ok: true });
  });

  // ── Static Web Client (Dream Vite build) ─────────────────────────────
  const resolvedClientDir =
    clientDir && existsSync(path.join(clientDir, "index.html"))
      ? path.resolve(clientDir)
      : null;
  const staticHandler = resolvedClientDir
    ? sirv(resolvedClientDir, { single: false, dev: false, etag: true })
    : null;
  const indexHtml = resolvedClientDir
    ? readFileSync(path.join(resolvedClientDir, "index.html"), "utf8")
    : null;

  if (staticHandler && indexHtml) {
    app.get("*", async (c) => {
      if (c.req.path.startsWith("/relay/")) {
        return c.json({ error: "Not found." }, 404);
      }
      // Serve static assets from dist/, else SPA fallback index.html.
      const filePath = path.join(
        resolvedClientDir,
        c.req.path.replace(/^\/+/, ""),
      );
      if (
        c.req.path !== "/" &&
        filePath.startsWith(resolvedClientDir) &&
        existsSync(filePath) &&
        !filePath.endsWith(path.sep)
      ) {
        return new Promise((resolve) => {
          const req = c.env?.incoming;
          const res = c.env?.outgoing;
          if (!req || !res) {
            resolve(c.html(indexHtml));
            return;
          }
          staticHandler(req, res, () => {
            resolve(c.html(indexHtml));
          });
        });
      }
      return c.html(indexHtml);
    });
  }

  // ── HTTP + WebSocket Server ──────────────────────────────────────────
  const wss = new WebSocketServer({ noServer: true });
  const server = serve({
    fetch: app.fetch,
    hostname: host,
    port,
  });

  await new Promise((resolve, reject) => {
    server.once("listening", resolve);
    server.once("error", reject);
  });

  const address = server.address();
  const actualPort =
    address && typeof address === "object" ? address.port : port;
  const origin = publicOrigin || `http://${host}:${actualPort}`;

  const rejectUpgrade = (
    /** @type {import("node:stream").Duplex} */ socket,
    /** @type {number} */ status,
    /** @type {string} */ text,
  ) => {
    socket.write(
      `HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(text)}\r\n\r\n${text}`,
    );
    socket.destroy();
  };

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", origin);

    if (url.pathname === "/relay/ws/host") {
      const token =
        readAuthTokenFromHeaders(req.headers) ?? url.searchParams.get("token");
      const machine = store.verifyMachineToken(token);
      if (!machine) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.attachHost({
          machineId: machine.id,
          userId: machine.userId,
          ws,
        });
      });
      return;
    }

    if (url.pathname === "/relay/ws/events") {
      const token =
        readAuthTokenFromHeaders(req.headers) ?? url.searchParams.get("token");
      const verified = store.verifySession(token);
      if (!verified) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.attachPresence({ userId: verified.user.id, ws });
      });
      return;
    }

    const clientMatch = url.pathname.match(/^\/relay\/ws\/client\/([^/]+)$/);
    if (clientMatch) {
      const machineId = decodeURIComponent(clientMatch[1]);
      const token =
        readAuthTokenFromHeaders(req.headers) ?? url.searchParams.get("token");
      const verified = store.verifySession(token);
      if (!verified) {
        rejectUpgrade(socket, 401, "Unauthorized");
        return;
      }
      const machine = store.getMachine(machineId, verified.user.id);
      if (!machine) {
        rejectUpgrade(socket, 404, "Machine not found");
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        hub.attachClient({
          machineId: machine.id,
          userId: verified.user.id,
          ws,
        });
      });
      return;
    }

    rejectUpgrade(socket, 404, "Not found");
  });

  return {
    port: actualPort,
    origin,
    wsOrigin: origin.replace(/^http/, "ws"),
    store,
    hub,
    async close() {
      hub.closeAll();
      wss.close();
      await new Promise((resolve) => server.close(() => resolve(undefined)));
      store.close();
    },
  };
}
