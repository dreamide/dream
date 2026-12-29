import {
  catalogMatchesHost,
  hostProtocolProblem,
  matchesPinnedIdentity,
  refused,
  requestCatalogProbe,
} from "@dream/protocol/host-verification.js";
/**
 * The one rule for a host's refusal: 401 or 403 means the credential is
 * refused, which retrying cannot change until an explicit connect; any
 * other status may pass. Used for authorization, the catalog probe and an
 * HTTPS link's later session checks alike.
 * @param {string} what
 * @param {number} status
 */
export function routeRefusal(what, status) {
  const credential = status === 401 || status === 403;
  return Object.assign(new Error(`${what} (${status}).`), {
    fatal: credential,
    status,
    ...(credential ? { refusal: "unauthorized" } : {}),
  });
}

export async function readyLink(link, { signal, pinned }) {
  if (link.authorize) {
    const response = await link.authorize(signal);
    await response.body?.cancel();
    if (!response.ok)
      throw routeRefusal("The route refused access", response.status);
  }
  signal.throwIfAborted();
  const endpoint = link.endpoint;
  if (pinned && !matchesPinnedIdentity(pinned, endpoint))
    throw refused(
      "identity",
      "This route reaches a different host than the saved connection.",
    );
  if (!endpoint.hostId || !endpoint.fingerprint)
    throw refused(
      "identity",
      "External requires a Host with a persistent identity and key fingerprint.",
    );
  const response = await requestCatalogProbe({
    baseUrl: endpoint.baseUrl,
    signal,
    fetchImpl: link.request,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw routeRefusal("The route refused catalog access", response.status);
  }
  const catalog = await response.json();
  const problem = hostProtocolProblem(
    catalog?.host?.hostProtocolVersion ?? endpoint.hostProtocolVersion,
  );
  if (problem) throw refused("protocol", problem);
  if (endpoint.hostId && !catalogMatchesHost(catalog, endpoint))
    throw refused(
      "identity",
      "The route's catalog does not match its verified host.",
    );
  signal.throwIfAborted();
  return endpoint;
}
