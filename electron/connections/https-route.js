// The desktop's HTTPS route to a Host: dials it through a verified HTTPS
// connection (host/verified-https.js), pairs, and keeps the session the
// Host issued as this device's credential.

import { createVerifiedHttps, httpsOrigin } from "@dream/host";
import { HOST_ROUTES } from "@dream/protocol/host-routes.js";
import {
  matchesPinnedIdentity,
  refused,
} from "@dream/protocol/host-verification.js";
import { routeRefusal } from "./https-readiness.js";

const fatal = (message) => Object.assign(new Error(message), { fatal: true });

/** The host's reason for refusing, as it worded it (plain text), or null. */
const refusal = async (response) => {
  const text = (await response.text().catch(() => "")).trim();
  return text ? text.slice(0, 300) : null;
};

export function createHttpsRoutes({
  credentials,
  ca,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  /** Stores the session a verified host issued as this device's credential. */
  const keepSession = (transport, origin, result) => {
    if (typeof result?.token !== "string" || !result.session)
      throw fatal("The host did not issue a device session.");
    const host = transport.getDescriptor();
    const credentialId = credentials.put({
      origin,
      token: result.token,
      hostId: host.hostId,
      fingerprint: host.fingerprint,
    });
    return { credentialId, origin, host };
  };

  return {
    matching: (origin) => credentials.matching(origin),
    forgetOrigin: (origin) => credentials.removeOrigin(origin),
    /**
     * Pairs with a short code created on the host (Settings > Sharing &
     * access, or `dream-host pair`): the host proves who it is on this
     * connection, then redeems the code for this desktop's session at once.
     * `signal` stops an attempt in flight.
     */
    async pairWithCode({
      address,
      code,
      deviceName,
      expectedIdentity,
      knownIdentities,
      signal,
    }) {
      credentials.check?.();
      let origin;
      try {
        origin = httpsOrigin(address);
      } catch {
        throw fatal("Enter the host's HTTPS address.");
      }
      const transport = createVerifiedHttps({
        origin,
        expectedIdentity,
        knownIdentities,
        ca,
      });
      try {
        const response = await transport.request(
          `${origin}${HOST_ROUTES.remotePairCode.path}`,
          {
            method: HOST_ROUTES.remotePairCode.method,
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ code, deviceName, clientKind: "native" }),
            signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]),
          },
        );
        if (!response.ok) {
          const error = fatal(
            (await refusal(response)) ??
              `Pairing was refused (${response.status}).`,
          );
          if (response.status === 401) error.invalidPairingCode = true;
          throw error;
        }
        return keepSession(transport, origin, await response.json());
      } finally {
        transport.close();
      }
    },
    /**
     * The HTTPS route adapter: one link over a paired route. The device
     * credential and its host are checked against `expectedIdentity`
     * before the credential is sent, and every socket proves its host
     * before a request uses it. Readiness is the route supervisor's; once
     * authorized, the link renews its session every 15 s and reports it
     * lost when that fails.
     */
    async open(route, { signal, expectedIdentity, onLost }) {
      let grant;
      try {
        grant = credentials.get(route.credentialId);
      } catch (error) {
        error.fatal = true;
        throw error;
      }
      const origin = httpsOrigin(route.origin);
      if (
        grant.origin !== origin ||
        (expectedIdentity && !matchesPinnedIdentity(expectedIdentity, grant))
      )
        throw refused(
          "unauthorized",
          "This route's device credential belongs to another origin or host. Pair it again.",
        );
      signal.throwIfAborted();
      const transport = createVerifiedHttps({
        origin,
        expectedIdentity: grant,
        onLost,
        ca,
      });
      let timer;
      let closed = false;
      const close = () => {
        closed = true;
        clearTimer(timer);
        signal.removeEventListener("abort", close);
        transport.close();
      };
      signal.addEventListener("abort", close, { once: true });
      const request = async (url, init = {}) => {
        const headers = new Headers(init.headers);
        headers.delete("x-dream-api-token");
        headers.delete("cookie");
        headers.set("authorization", `Bearer ${grant.token}`);
        const response = await transport.request(url, { ...init, headers });
        if (response.status === 401)
          onLost(
            refused(
              "unauthorized",
              "This device's access was revoked or expired. Pair again with a new code.",
            ),
          );
        return response;
      };
      const renew = (renewSignal) =>
        request(`${origin}${HOST_ROUTES.remoteSessionRenew.path}`, {
          method: HOST_ROUTES.remoteSessionRenew.method,
          headers: { "content-type": "application/json" },
          body: "{}",
          signal: AbortSignal.any([renewSignal, AbortSignal.timeout(15_000)]),
        });
      const poll = () => {
        if (closed) return;
        timer = setTimer(() => {
          void renew(signal).then(async (response) => {
            await response.body?.cancel();
            if (response.ok) poll();
            else
              onLost(
                routeRefusal("The HTTPS route refused access", response.status),
              );
          }, onLost);
        }, 15_000);
        timer.unref?.();
      };
      return {
        // Known once the first socket proved its host, during `authorize`.
        get endpoint() {
          return {
            ...transport.getDescriptor(),
            baseUrl: origin,
            fetch: request,
            socketOptions: { agent: transport.agent },
          };
        },
        request,
        async authorize(authorizeSignal) {
          const response = await renew(authorizeSignal);
          if (response.ok) poll();
          return response;
        },
        close,
      };
    },
    forget: (credentialId) => credentials.remove(credentialId),
  };
}
