import { readyLink } from "@dream/desktop-shared/route-supervisor.js";
import { httpsOrigin, NO_PROCESS_SESSIONS, serveApp } from "@dream/host";
import { Hono } from "hono";
import { registerEdgeRoutes } from "./desktop-host.js";

export function nextChoice(current, requested) {
  if (requested?.kind === "local") return { kind: "local" };
  if (requested?.kind !== "external")
    throw new Error("Choose Local or External.");
  const origin = httpsOrigin(requested.origin);
  return current.origin === origin ? current : { kind: "external", origin };
}

// Open a fresh, verified connection after a loss. Never retry the caller's request.
export function externalHost({ routes, choice }) {
  const controller = new AbortController();
  const { signal } = controller;
  let pending = null;
  let active = null;
  let refusal = null;
  let server;
  const connect = async () => {
    signal.throwIfAborted();
    let lost;
    let link;
    link = await routes.open(choice, {
      signal,
      expectedIdentity: choice.identity,
      onLost(error) {
        lost = error ?? new Error("The Host disconnected.");
        if (lost.refusal) refusal = lost;
        if (active && active.link === link) {
          active = null;
          link.close();
        }
      },
    });
    try {
      const endpoint = await readyLink(link, {
        signal,
        pinned: choice.identity,
        needsIdentity: true,
      });
      if (lost) throw lost;
      active = { link, endpoint };
      return endpoint;
    } catch (error) {
      link.close();
      throw lost ?? error;
    }
  };
  const resolveEndpoint = () => {
    if (refusal) return Promise.reject(refusal);
    if (active) return Promise.resolve(active.endpoint);
    pending ??= connect()
      .catch((error) => {
        if (error.refusal) refusal = error;
        throw error;
      })
      .finally(() => {
        pending = null;
      });
    return pending;
  };
  return {
    mode: "detached",
    processSessions: NO_PROCESS_SESSIONS,
    verify: resolveEndpoint,
    startRemoteAccess: async () => {},
    async listen({ apiToken, port }) {
      const app = new Hono();
      app.onError((error, c) => {
        if (refusal || error.refusal) {
          const reason = refusal ?? error;
          c.header("X-Dream-Host-Refusal", reason.refusal);
          return c.text(
            reason.message,
            reason.refusal === "unauthorized" ? 401 : 409,
          );
        }
        c.header("X-Dream-Host-Offline", "1");
        return c.text(error.message, 503);
      });
      registerEdgeRoutes(app, {
        apiToken,
        external: true,
        // The verified transport distinguishes a lost session from a cancelled request.
        resolveEndpoint,
        shutdownMessage: "Manage this Host on its own computer.",
      });
      server = await serveApp(app, { hostname: "127.0.0.1", port });
      return server.port;
    },
    async close() {
      controller.abort();
      active = null;
      await server?.close();
    },
  };
}

export async function openExternal({
  profile,
  routes,
  requestCode,
  recover,
  deviceName,
}) {
  let choice = profile.read();
  let needsCode = !choice.credentialId;
  for (;;) {
    let host;
    try {
      if (!choice.credentialId) {
        const grant = routes.matching?.(choice.origin);
        if (grant) {
          choice = { ...choice, ...grant };
          needsCode = false;
          profile.save(choice);
        }
      }
      if (needsCode) {
        const code = await requestCode(choice.origin);
        if (!code)
          throw new Error(
            "Pairing cancelled. Retry with a device code or change the Host setting.",
          );
        const result = await routes.pairWithCode({
          address: choice.origin,
          code,
          deviceName,
          expectedIdentity: choice.identity,
          signal: new AbortController().signal,
        });
        choice = {
          kind: "external",
          origin: result.origin,
          identity: {
            hostId: result.host.hostId,
            fingerprint: result.host.fingerprint,
          },
          credentialId: result.credentialId,
        };
        profile.save(choice);
        needsCode = false;
      }
      host = externalHost({ routes, choice });
      await host.verify();
      return { host, identity: choice.identity };
    } catch (error) {
      await host?.close();
      if (error.refusal === "unauthorized") needsCode = true;
      if (!(await recover(error, choice))) return null;
    }
  }
}
