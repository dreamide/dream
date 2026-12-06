import { expect, it } from "vitest";
import {
  AuthError,
  createHostAuth,
  LOCAL_PRINCIPAL,
  PAIRING_TTL_MS,
} from "./host-auth.js";

const setup = () => {
  let time = Date.parse("2026-10-30T12:00:00Z");
  const writes = [];
  const auth = createHostAuth({
    getReader: () => ({ read: async () => [] }),
    getWriter: () => ({
      ready: async () => true,
      settled: async () => true,
      write: async (type, payload) => {
        writes.push({ type, payload });
        return true;
      },
    }),
    now: () => time,
  });
  return {
    auth,
    writes,
    advance: (ms) => {
      time += ms;
    },
  };
};

it("a pairing code redeems at once for a session, and only once", async () => {
  const { auth } = setup();
  const { code, scopes } = auth.createPairing(LOCAL_PRINCIPAL, {
    scopes: ["view"],
  });
  expect(code).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}$/);
  expect(scopes).toEqual(["view"]);

  const paired = await auth.redeemPairingCode({
    code: code.toLowerCase().replace("-", " "),
    deviceName: "Studio",
    clientKind: "native",
  });
  expect(paired.session).toMatchObject({
    clientKind: "native",
    deviceName: "Studio",
    scopes: ["view"],
  });
  expect(await auth.authenticate(paired.token)).not.toBeNull();

  await expect(auth.redeemPairingCode({ code })).rejects.toThrow(
    /invalid, used or expired/,
  );
});

it("an expired code is refused", async () => {
  const { auth, advance } = setup();
  const { code } = auth.createPairing(LOCAL_PRINCIPAL);
  advance(PAIRING_TTL_MS);
  await expect(auth.redeemPairingCode({ code })).rejects.toBeInstanceOf(
    AuthError,
  );
});

it("code attempts are rate limited across the host", async () => {
  const { auth, advance } = setup();
  const { code } = auth.createPairing(LOCAL_PRINCIPAL);
  for (let attempt = 0; attempt < 10; attempt += 1) {
    await expect(auth.redeemPairingCode({ code: "0000-0000" })).rejects.toThrow(
      /invalid/,
    );
  }
  await expect(auth.redeemPairingCode({ code })).rejects.toMatchObject({
    status: 429,
  });
  advance(60_000);
  await expect(auth.redeemPairingCode({ code })).resolves.toHaveProperty(
    "token",
  );
});

it("renew updates in-memory expiry immediately while throttling database touch writes", async () => {
  const { auth, writes, advance } = setup();
  const { code } = auth.createPairing(LOCAL_PRINCIPAL, { scopes: ["operate"] });
  const paired = await auth.redeemPairingCode({
    code,
    deviceName: "Laptop",
    clientKind: "native",
  });
  const principal = await auth.authenticate(paired.token);
  const touchWrites = () =>
    writes.filter((entry) => entry.payload?.type === "touch");
  expect(touchWrites()).toHaveLength(0);

  // Frequent liveness renewals extend in-memory timestamps without writing SQLite.
  advance(15_000);
  const renewedSoon = await auth.renew(principal);
  expect(renewedSoon.lastUsedAt).toBe("2026-10-30T12:00:15.000Z");
  expect(touchWrites()).toHaveLength(0);

  advance(15_000);
  const renewedAgain = await auth.renew(principal);
  expect(renewedAgain.lastUsedAt).toBe("2026-10-30T12:00:30.000Z");
  expect(touchWrites()).toHaveLength(0);

  // Once TOUCH_WRITE_MS (1h) has elapsed since the last persisted touch, write once.
  advance(60 * 60_000);
  await auth.renew(principal);
  expect(touchWrites()).toHaveLength(1);

  // Subsequent quick renewals stay throttled again.
  advance(15_000);
  await auth.renew(principal);
  expect(touchWrites()).toHaveLength(1);
});

it("an App token is kept as a verifier, acts under its Grant and ends when revoked", async () => {
  const { auth, writes, advance } = setup();
  const { appToken, token } = await auth.createAppToken(LOCAL_PRINCIPAL, {
    name: "Notes",
  });
  // The defaults: operate, its own Projects, edits accepted.
  expect(appToken).toMatchObject({
    ceiling: "auto-accept-edits",
    name: "Notes",
    reach: { mode: "own" },
    scopes: ["view", "operate"],
  });
  const secret = token.split(".")[2];
  const saved = writes.find(
    (entry) => entry.type === "app-token" && entry.payload.type === "save",
  );
  expect(JSON.stringify(saved)).not.toContain(secret);
  expect(saved.payload.token.verifier).toMatch(/^[0-9a-f]{64}$/);

  const principal = await auth.authenticate(token);
  expect(principal).toMatchObject({
    ceiling: "auto-accept-edits",
    kind: "app",
    tokenId: appToken.id,
  });
  expect(await auth.authenticate(`dapp.${appToken.id}.wrong`)).toBeNull();

  let closed = 0;
  auth.track(principal, () => {
    closed += 1;
  });
  await auth.revokeAppToken(LOCAL_PRINCIPAL, appToken.id);
  expect(closed).toBe(1);
  expect(auth.isActive(principal)).toBe(false);
  expect(await auth.authenticate(token)).toBeNull();

  const expiring = await auth.createAppToken(LOCAL_PRINCIPAL, {
    expiresAt: "2026-10-30T13:00:00Z",
  });
  advance(60 * 60_000);
  expect(await auth.authenticate(expiring.token)).toBeNull();
});

it("an App token is never granted more than its maker holds", async () => {
  const { auth } = setup();
  const maker = await auth.authenticate(
    (
      await auth.createAppToken(LOCAL_PRINCIPAL, {
        ceiling: "ask",
        reach: "all",
        scopes: ["manage"],
      })
    ).token,
  );
  const made = await auth.createAppToken(maker, {
    ceiling: "full-access",
    reach: "own",
  });
  expect(made.appToken.ceiling).toBe("ask");
  const own = await auth.authenticate(
    (await auth.createAppToken(LOCAL_PRINCIPAL, { scopes: ["manage"] })).token,
  );
  await expect(
    auth.createAppToken(own, { reach: "all" }),
  ).rejects.toMatchObject({ status: 403 });
  const viewer = await auth.authenticate(
    (await auth.createAppToken(LOCAL_PRINCIPAL, { scopes: ["view"] })).token,
  );
  await expect(auth.createAppToken(viewer, {})).rejects.toMatchObject({
    status: 403,
  });
  for (const bad of [
    { reach: ["not an id!"] },
    { ceiling: "everything" },
    { origins: ["not an origin"] },
    { expiresAt: "2020-01-01T00:00:00Z" },
  ]) {
    await expect(
      auth.createAppToken(LOCAL_PRINCIPAL, bad),
    ).rejects.toMatchObject({ status: 400 });
  }
});

it("an App token pairs only apps, and what it makes expires with it", async () => {
  const { auth } = setup();
  const maker = await auth.authenticate(
    (
      await auth.createAppToken(LOCAL_PRINCIPAL, {
        expiresAt: "2026-10-30T13:00:00Z",
        reach: "all",
        scopes: ["manage"],
      })
    ).token,
  );
  expect(() => auth.createPairing(maker, { scopes: ["view"] })).toThrow(
    /pair only apps/,
  );
  expect(
    auth.createPairing(maker, { app: { reach: "own" }, scopes: ["view"] }).app,
  ).toBe(true);
  const forever = await auth.createAppToken(maker, { reach: "own" });
  expect(forever.appToken.expiresAt).toBe("2026-10-30T13:00:00.000Z");
  const later = await auth.createAppToken(maker, {
    expiresAt: "2026-12-01T00:00:00Z",
    reach: "own",
  });
  expect(later.appToken.expiresAt).toBe("2026-10-30T13:00:00.000Z");
});
