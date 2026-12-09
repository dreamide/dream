import { describe, expect, it } from "vitest";
import {
  isLoopbackHost,
  normalizeRelayUrl,
  parseRelayUrl,
  requireRelayUrl,
} from "./relay-url.js";

describe("relay-url", () => {
  it("recognizes loopback hosts", () => {
    expect(isLoopbackHost("localhost")).toBe(true);
    expect(isLoopbackHost("127.0.0.1")).toBe(true);
    expect(isLoopbackHost("::1")).toBe(true);
    expect(isLoopbackHost("[::1]")).toBe(true);
    expect(isLoopbackHost("relay.example.com")).toBe(false);
  });

  it("normalizes valid HTTPS and loopback HTTP origins and rejects insecure/path/credential URLs", () => {
    expect(normalizeRelayUrl("https://relay.example.com/")).toBe(
      "https://relay.example.com",
    );
    expect(normalizeRelayUrl("http://127.0.0.1:4100/")).toBe(
      "http://127.0.0.1:4100",
    );
    expect(normalizeRelayUrl("http://localhost:4100")).toBe(
      "http://localhost:4100",
    );
    expect(normalizeRelayUrl("http://[::1]:4100")).toBe("http://[::1]:4100");
    expect(normalizeRelayUrl("relay.example.com")).toBeNull();
    expect(
      normalizeRelayUrl("relay.example.com", { allowImplicitHttps: true }),
    ).toBe("https://relay.example.com");

    expect(parseRelayUrl("")).toMatchObject({ ok: false, code: "empty" });
    expect(parseRelayUrl("ftp://relay.example.com")).toMatchObject({
      ok: false,
      code: "protocol",
    });
    expect(parseRelayUrl("https://u:p@relay.example.com")).toMatchObject({
      ok: false,
      code: "credentials",
    });
    expect(parseRelayUrl("http://relay.example.com")).toMatchObject({
      ok: false,
      code: "insecure",
    });
    expect(parseRelayUrl("https://relay.example.com/subpath")).toMatchObject({
      ok: false,
      code: "path",
    });
    expect(parseRelayUrl("https://relay.example.com/?a=1")).toMatchObject({
      ok: false,
      code: "path",
    });
    expect(() =>
      requireRelayUrl("http://relay.example.com", { allowImplicitHttps: true }),
    ).toThrow(/https:\/\//i);
  });
});
