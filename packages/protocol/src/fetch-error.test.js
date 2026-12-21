import { describe, expect, it } from "vitest";
import { describeFetchError, formatFetchError } from "./fetch-error.js";

const fetchFailedWith = (cause) => new TypeError("fetch failed", { cause });

describe("describeFetchError / formatFetchError", () => {
  it("explains DNS lookup failures with hostname and code", () => {
    const err = fetchFailedWith(
      Object.assign(new Error("getaddrinfo ENOTFOUND relay.example.com"), {
        code: "ENOTFOUND",
        hostname: "relay.example.com",
      }),
    );
    expect(formatFetchError("https://relay.example.com", err)).toBe(
      "Could not reach https://relay.example.com: DNS lookup failed for relay.example.com (ENOTFOUND).",
    );
  });

  it("unwraps AggregateError causes from dual-stack connects and prefers concrete codes", () => {
    const agg = Object.assign(
      new AggregateError(
        [
          Object.assign(new Error("connect ENETUNREACH ::1:443"), {
            code: "ENETUNREACH",
          }),
          Object.assign(new Error("connect ECONNREFUSED 127.0.0.1:443"), {
            code: "ECONNREFUSED",
          }),
        ],
        "",
      ),
      { code: undefined },
    );
    expect(
      formatFetchError("https://relay.example.com", fetchFailedWith(agg)),
    ).toBe(
      "Could not reach https://relay.example.com: connection refused (ECONNREFUSED).",
    );
  });

  it("explains unexpected redirects from redirect: 'error'", () => {
    const err = fetchFailedWith(new Error("unexpected redirect"));
    expect(formatFetchError("https://relay.example.com", err)).toBe(
      "Could not reach https://relay.example.com: server returned an unexpected redirect.",
    );
  });

  it("explains TLS certificate and protocol errors", () => {
    expect(
      describeFetchError(
        fetchFailedWith(
          Object.assign(new Error("certificate has expired"), {
            code: "CERT_HAS_EXPIRED",
          }),
        ),
      ),
    ).toBe("TLS certificate has expired (CERT_HAS_EXPIRED)");

    expect(
      describeFetchError(
        fetchFailedWith(
          Object.assign(new Error("self-signed certificate"), {
            code: "DEPTH_ZERO_SELF_SIGNED_CERT",
          }),
        ),
      ),
    ).toBe("self-signed TLS certificate (DEPTH_ZERO_SELF_SIGNED_CERT)");

    expect(
      describeFetchError(
        fetchFailedWith(
          Object.assign(new Error("unable to verify the first certificate"), {
            code: "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
          }),
        ),
      ),
    ).toBe(
      "TLS certificate could not be verified (UNABLE_TO_VERIFY_LEAF_SIGNATURE)",
    );

    expect(
      describeFetchError(
        fetchFailedWith(
          Object.assign(new Error("wrong version number"), {
            code: "ERR_SSL_WRONG_VERSION_NUMBER",
          }),
        ),
      ),
    ).toBe(
      "TLS/SSL error: wrong version number (ERR_SSL_WRONG_VERSION_NUMBER)",
    );
  });

  it("explains timeouts, aborts, and unexpected socket closes", () => {
    const timeout = new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError",
    );
    expect(formatFetchError("https://relay.example.com", timeout)).toBe(
      "Could not reach https://relay.example.com: request timed out.",
    );

    const connectTimeout = fetchFailedWith(
      Object.assign(new Error("Connect Timeout Error"), {
        code: "UND_ERR_CONNECT_TIMEOUT",
      }),
    );
    expect(describeFetchError(connectTimeout)).toBe("connection timed out");

    const aborted = new DOMException("Aborted", "AbortError");
    expect(describeFetchError(aborted)).toBe("request was cancelled");

    const socketErr = fetchFailedWith(
      Object.assign(new Error("other side closed"), {
        code: "UND_ERR_SOCKET",
      }),
    );
    expect(describeFetchError(socketErr)).toBe(
      "connection closed unexpectedly (other side closed)",
    );
  });

  it("falls back cleanly for generic browser errors, custom causes, and cycles", () => {
    expect(
      formatFetchError(
        "https://relay.example.com",
        new TypeError("Failed to fetch"),
      ),
    ).toBe(
      "Could not reach https://relay.example.com: network request failed.",
    );

    expect(describeFetchError(fetchFailedWith(new Error("bad port")))).toBe(
      "bad port",
    );

    const cyclic = new TypeError("fetch failed");
    Object.defineProperty(cyclic, "cause", { value: cyclic });
    expect(describeFetchError(cyclic)).toBe("network request failed");

    expect(
      formatFetchError(
        "https://relay.example.com",
        new Error("Proxy authentication required."),
      ),
    ).toBe(
      "Could not reach https://relay.example.com: Proxy authentication required.",
    );
  });
});
