// Turns opaque `fetch()` rejections (Node/undici's `TypeError: fetch failed`,
// browser `TypeError: Failed to fetch`, `AggregateError` happy-eyeballs
// failures, and `TimeoutError`) into readable, actionable messages.

const GENERIC_FETCH_MESSAGES = new Set([
  "",
  "error",
  "fetch failed",
  "failed to fetch",
  "load failed",
  "networkerror when attempting to fetch resource.",
  "network request failed",
]);

const UNREACHABLE_FALLBACK_CODES = new Set([
  "EADDRNOTAVAIL",
  "EHOSTUNREACH",
  "ENETDOWN",
  "ENETUNREACH",
]);

const MAX_DETAIL_LENGTH = 200;

const sanitizeDetail = (/** @type {string} */ value) =>
  value.replace(/\s+/g, " ").trim().slice(0, MAX_DETAIL_LENGTH);

const isGenericMessage = (/** @type {string} */ value) =>
  GENERIC_FETCH_MESSAGES.has(value.trim().toLowerCase());

/**
 * Picks child errors from an `AggregateError` in priority order so dual-stack
 * (IPv6 + IPv4) failures prefer a concrete refusal/timeout/TLS error over an
 * IPv6 `ENETUNREACH`.
 * @param {unknown[]} errors
 */
const orderAggregateErrors = (errors) => {
  const specific = [];
  const fallback = [];
  for (const entry of errors) {
    const code =
      entry && typeof entry === "object" && "code" in entry
        ? entry.code
        : undefined;
    if (typeof code === "string" && UNREACHABLE_FALLBACK_CODES.has(code)) {
      fallback.push(entry);
    } else {
      specific.push(entry);
    }
  }
  return [...specific, ...fallback];
};

/**
 * Extracts structured details from an error and its `cause` / `AggregateError`
 * chain without throwing or looping on cycles.
 * @param {unknown} error
 */
const inspectErrorChain = (error) => {
  /** @type {string[]} */
  const names = [];
  /** @type {string[]} */
  const causeMessages = [];
  /** @type {string | null} */
  let code = null;
  /** @type {string | null} */
  let hostname = null;
  let topMessage = "";

  const seen = new Set();
  /** @type {Array<{ node: unknown, isTop: boolean }>} */
  const queue = [{ node: error, isTop: true }];

  while (queue.length > 0) {
    const item = queue.shift();
    if (!item) break;
    const { node, isTop } = item;
    if (!node || typeof node !== "object" || seen.has(node)) continue;
    seen.add(node);

    const record = /** @type {Record<string, unknown>} */ (node);
    if (typeof record.name === "string" && record.name.trim()) {
      names.push(record.name.trim());
    }
    if (typeof record.code === "string" && record.code.trim()) {
      const nextCode = record.code.trim();
      if (
        !code ||
        (UNREACHABLE_FALLBACK_CODES.has(code) &&
          !UNREACHABLE_FALLBACK_CODES.has(nextCode))
      ) {
        code = nextCode;
      }
    }
    if (!hostname && typeof record.hostname === "string" && record.hostname) {
      hostname = record.hostname.trim();
    }
    if (typeof record.message === "string") {
      const cleaned = sanitizeDetail(record.message);
      if (isTop) {
        topMessage = cleaned;
      } else if (!isGenericMessage(cleaned)) {
        causeMessages.push(cleaned);
      }
    }

    if ("cause" in record && record.cause) {
      queue.push({ node: record.cause, isTop: false });
    }
    if (Array.isArray(record.errors) && record.errors.length > 0) {
      for (const child of orderAggregateErrors(record.errors)) {
        queue.push({ node: child, isTop: false });
      }
    }
  }

  return {
    causeMessage: causeMessages[0] ?? "",
    causeMessages,
    code,
    hostname,
    names,
    topMessage,
  };
};

const networkErrors = new Map([
  ["ECONNREFUSED", "connection refused"],
  ["ECONNRESET", "connection reset by server"],
  ["EPIPE", "connection closed unexpectedly"],
  ["ENETUNREACH", "network unreachable"],
  ["EHOSTUNREACH", "host unreachable"],
  ["ENETDOWN", "network is down"],
  ["CERT_HAS_EXPIRED", "TLS certificate has expired"],
  ["CERT_NOT_YET_VALID", "TLS certificate is not yet valid"],
  ["DEPTH_ZERO_SELF_SIGNED_CERT", "self-signed TLS certificate"],
  ["SELF_SIGNED_CERT_IN_CHAIN", "self-signed TLS certificate"],
  ["UNABLE_TO_VERIFY_LEAF_SIGNATURE", "TLS certificate could not be verified"],
  ["UNABLE_TO_GET_ISSUER_CERT", "TLS certificate could not be verified"],
  [
    "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
    "TLS certificate could not be verified",
  ],
  ["CERT_UNTRUSTED", "TLS certificate could not be verified"],
  ["ERR_TLS_CERT_ALTNAME_INVALID", "TLS certificate does not match hostname"],
  ["HOSTNAME_MISMATCH", "TLS certificate does not match hostname"],
]);

// Cancellation and redirect failures can carry a secondary socket error.
const requestFailure = ({ names, code, causeMessages, topMessage }) => {
  if (
    names.includes("TimeoutError") ||
    code === "UND_ERR_HEADERS_TIMEOUT" ||
    code === "UND_ERR_BODY_TIMEOUT"
  ) {
    return "request timed out";
  }
  if (code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT") {
    return "connection timed out";
  }
  if (names.includes("AbortError")) {
    return "request was cancelled";
  }

  if (
    causeMessages.some((msg) => /unexpected redirect/i.test(msg)) ||
    /unexpected redirect/i.test(topMessage)
  ) {
    return "server returned an unexpected redirect";
  }
};

const networkFailure = ({ code, hostname, causeMessage }) => {
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") {
    const label =
      code === "ENOTFOUND"
        ? "DNS lookup failed"
        : "temporary DNS lookup failure";
    return hostname
      ? `${label} for ${hostname} (${code})`
      : `${label} (${code})`;
  }
  if (code === "UND_ERR_SOCKET")
    return `connection closed unexpectedly (${causeMessage || code})`;
  const label = networkErrors.get(code);
  if (label) return `${label} (${code})`;
};

const fallbackReason = ({ causeMessage, code, topMessage }) => {
  if (
    code &&
    (code === "EPROTO" ||
      code.startsWith("ERR_SSL_") ||
      code.startsWith("ERR_TLS_"))
  ) {
    if (!causeMessage) return `TLS/SSL error (${code})`;
    return causeMessage.includes(code)
      ? `TLS/SSL error: ${causeMessage}`
      : `TLS/SSL error: ${causeMessage} (${code})`;
  }

  if (causeMessage) {
    return code && !causeMessage.includes(code)
      ? `${causeMessage} (${code})`
      : causeMessage;
  }

  if (code) return code;
  if (!isGenericMessage(topMessage)) return topMessage;
  return "network request failed";
};

/**
 * Returns a short, human-readable reason for a `fetch()` failure without a
 * trailing period (for example, `"connection refused (ECONNREFUSED)"` or
 * `"request timed out"`).
 * @param {unknown} error
 * @returns {string}
 */
export const describeFetchError = (error) => {
  if (error == null) return "network request failed";
  if (typeof error !== "object") {
    const text = sanitizeDetail(String(error));
    return isGenericMessage(text) ? "network request failed" : text;
  }

  const details = inspectErrorChain(error);
  return (
    requestFailure(details) ??
    networkFailure(details) ??
    fallbackReason(details)
  );
};

/**
 * Formats an actionable error message for a failed HTTP request to `target`.
 * @param {string} target
 * @param {unknown} error
 * @returns {string}
 */
export const formatFetchError = (target, error) => {
  const detail = describeFetchError(error);
  const punctuated = /[.!?]$/.test(detail) ? detail : `${detail}.`;
  return `Could not reach ${target}: ${punctuated}`;
};
