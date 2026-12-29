import { HOST_PROTOCOL_VERSION } from "@dream/protocol/host-protocol.js";
import { expect, test, vi } from "vitest";
import { nextChoice, openExternal } from "./external-host.js";

const identity = { hostId: "id", fingerprint: "SHA256:a" };
const origin = "https://host.example";
function setup() {
  let preference = { kind: "external", origin };
  const profile = {
    read: () => preference,
    save: (value) => {
      preference = value;
    },
  };
  const requestCode = vi.fn(async () => "code");
  const recover = vi.fn(async () => false);
  const endpoint = {
    ...identity,
    baseUrl: origin,
    hostProtocolVersion: HOST_PROTOCOL_VERSION,
  };
  const routes = {
    pairWithCode: vi.fn(async () => ({
      origin,
      host: identity,
      credentialId: "ref",
    })),
    open: vi.fn(async () => ({
      endpoint,
      close: vi.fn(),
      authorize: async () => new Response("{}"),
      request: async () =>
        Response.json({ host: endpoint, projects: [], chats: [] }),
    })),
  };
  return { profile, routes, requestCode, recover };
}

test("pair once, reuse the pin, and recover only an expired credential", async () => {
  const deps = setup();
  deps.routes.pairWithCode.mockRejectedValueOnce(new Error("Bad code"));
  deps.recover.mockResolvedValueOnce(true);
  const first = await openExternal(deps);
  await first.host.close();
  expect(deps.requestCode).toHaveBeenCalledTimes(2);
  const again = await openExternal(deps);
  await again.host.close();
  expect(deps.requestCode).toHaveBeenCalledTimes(2);
  expect(deps.routes.open.mock.lastCall[1].expectedIdentity).toEqual(identity);
  deps.routes.open.mockRejectedValueOnce(
    Object.assign(new Error("Expired"), { refusal: "unauthorized" }),
  );
  deps.recover.mockResolvedValueOnce(true);
  const repaired = await openExternal(deps);
  await repaired.host.close();
  expect(deps.routes.pairWithCode.mock.lastCall[0].expectedIdentity).toEqual(
    identity,
  );
});

test.each([
  "identity",
  "protocol",
  "offline",
  "locked",
])("%s never silently switches endpoints", async (reason) => {
  const deps = setup();
  deps.profile.save({
    kind: "external",
    identity,
    origin,
    credentialId: "ref",
  });
  deps.routes.open.mockRejectedValueOnce(
    Object.assign(new Error(reason), { refusal: reason }),
  );
  expect(await openExternal(deps)).toBeNull();
  expect(deps.requestCode).not.toHaveBeenCalled();
  expect(deps.profile.read().identity).toEqual(identity);
  expect(deps.recover).toHaveBeenCalledOnce();
});

test("a settings change accepts only a bare HTTPS origin and no renderer grant", () => {
  for (const value of [
    "http://host",
    "https://user@host",
    "https://host/path",
    "https://host/?token=secret",
    "https://host/#secret",
  ])
    expect(() =>
      nextChoice({ kind: "local" }, { kind: "external", origin: value }),
    ).toThrow();
  expect(
    nextChoice(
      { kind: "local" },
      { kind: "external", origin, identity, credentialId: "bad" },
    ),
  ).toEqual({ kind: "external", origin });
});

test("cancelling the device code offers recovery before any session starts", async () => {
  const deps = setup();
  deps.requestCode.mockResolvedValueOnce(null);
  expect(await openExternal(deps)).toBeNull();
  expect(deps.recover).toHaveBeenCalledOnce();
  expect(deps.routes.open).not.toHaveBeenCalled();
});
