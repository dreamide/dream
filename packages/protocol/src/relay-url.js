// Canonical normalization and validation for Dream Relay origins.
// Pure: no Node or browser globals, shared across the Host, desktop main
// process, and desktop-shared connection records.

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "::1"]);

/** Whether `hostname` is a loopback address where plain HTTP is permitted. */
export const isLoopbackHost = (/** @type {string} */ hostname) =>
  LOOPBACK_HOSTS.has(String(hostname).toLowerCase());

/**
 * Parses and validates a Dream Relay origin.
 *
 * Plain `http://` is allowed only for loopback addresses unless
 * `allowInsecureHttp` is explicitly set, so relay API keys and machine tokens
 * never traverse the network in clear text. Paths, query strings, hashes, and
 * embedded credentials are always rejected.
 *
 * @param {unknown} value
 * @param {{ allowImplicitHttps?: boolean, allowInsecureHttp?: boolean }} [options]
 * @returns {{ ok: true, origin: string } | { ok: false, code: "empty" | "invalid" | "protocol" | "credentials" | "insecure" | "path", message: string }}
 */
export const parseRelayUrl = (
  value,
  { allowImplicitHttps = false, allowInsecureHttp = false } = {},
) => {
  const raw = typeof value === "string" ? value.trim() : "";
  if (!raw) {
    return {
      ok: false,
      code: "empty",
      message: "Enter your relay server URL.",
    };
  }
  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(raw);
  const candidate = allowImplicitHttps && !hasScheme ? `https://${raw}` : raw;
  let url;
  try {
    url = new URL(candidate);
  } catch {
    return {
      ok: false,
      code: "invalid",
      message: "Relay URL must be a valid http:// or https:// address.",
    };
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    return {
      ok: false,
      code: "protocol",
      message: "Relay URL must be an http:// or https:// address.",
    };
  }
  if (url.username || url.password) {
    return {
      ok: false,
      code: "credentials",
      message: "Relay URL must not include embedded credentials.",
    };
  }
  if (
    url.protocol === "http:" &&
    !allowInsecureHttp &&
    !isLoopbackHost(url.hostname)
  ) {
    return {
      ok: false,
      code: "insecure",
      message:
        "Use https:// for remote relay servers (http:// is allowed for localhost only).",
    };
  }
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    return {
      ok: false,
      code: "path",
      message:
        "Relay URL must be a server origin without a path or query string (for example, https://relay.example.com).",
    };
  }
  return { ok: true, origin: url.origin };
};

/**
 * Normalizes a Dream Relay origin, or returns null when invalid.
 * @param {unknown} value
 * @param {{ allowImplicitHttps?: boolean, allowInsecureHttp?: boolean }} [options]
 */
export const normalizeRelayUrl = (value, options) => {
  const parsed = parseRelayUrl(value, options);
  return parsed.ok ? parsed.origin : null;
};

/**
 * Normalizes a required Dream Relay origin, throwing an actionable Error on
 * invalid input.
 * @param {unknown} value
 * @param {{ allowImplicitHttps?: boolean, allowInsecureHttp?: boolean }} [options]
 */
export const requireRelayUrl = (value, options) => {
  const parsed = parseRelayUrl(value, options);
  if (!parsed.ok) throw new Error(parsed.message);
  return parsed.origin;
};
