import { generateKeyPairSync } from "node:crypto";
import { getEventListeners } from "node:events";
import { describe, expect, it } from "vitest";
import { fingerprintPublicKey } from "./relay-crypto.js";
import {
  createRelayClientSession,
  createRelayHostSession,
} from "./relay-mux.js";

async function makeHostIdentity(hostId = "host_test_1") {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const privateKeyPem = privateKey.export({ format: "pem", type: "pkcs8" });
  const publicKeyBase64 = publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64");
  const fingerprint = await fingerprintPublicKey(publicKeyBase64);
  return {
    identity: { hostId, publicKey: publicKeyBase64, fingerprint },
    privateKeyPem: String(privateKeyPem),
    descriptor: {
      hostId,
      fingerprint,
      version: "0.39.0",
      hostProtocolVersion: 1,
      capabilities: ["host-socket", "host-identity"],
    },
  };
}

function wirePair({
  hostData,
  expectedIdentity = null,
  handleHttp = async () => new Response("ok"),
  handleSocket = () => ({ receive: () => {}, close: () => {} }),
  interceptHostToClient = (frame) => frame,
  onWireFrame = () => {},
}) {
  let hostSession;
  let clientSession;
  hostSession = createRelayHostSession({
    identity: hostData.identity,
    privateKeyPem: hostData.privateKeyPem,
    descriptor: hostData.descriptor,
    handleHttp,
    handleSocket,
    sendFrame: (frame) => {
      onWireFrame("h2c", frame);
      const next = interceptHostToClient(frame);
      if (next) queueMicrotask(() => clientSession.receiveFrame(next));
    },
  });
  clientSession = createRelayClientSession({
    machineId: hostData.identity.hostId,
    expectedIdentity,
    sendFrame: (frame) => {
      onWireFrame("c2h", frame);
      queueMicrotask(() => hostSession.receiveFrame(frame));
    },
  });
  return { clientSession, hostSession };
}

describe("relay-mux E2EE tunnel", () => {
  it("completes E2EE handshake, keeps payloads opaque on the wire, and handles JSON HTTP", async () => {
    const hostData = await makeHostIdentity();
    const wireLog = [];
    const { clientSession } = wirePair({
      hostData,
      expectedIdentity: {
        hostId: hostData.identity.hostId,
        publicKey: hostData.identity.publicKey,
        fingerprint: hostData.identity.fingerprint,
      },
      onWireFrame: (dir, frame) =>
        wireLog.push({ dir, raw: JSON.stringify(frame) }),
      handleHttp: async (req) => {
        const body = await req.json();
        return Response.json(
          { echoed: body.secret, path: new URL(req.url).pathname },
          { status: 201, headers: { "x-custom": "yes" } },
        );
      },
    });

    const verified = await clientSession.ready;
    expect(verified.hostId).toBe(hostData.identity.hostId);
    expect(verified.fingerprint).toBe(hostData.identity.fingerprint);
    expect(verified.version).toBe("0.39.0");

    const response = await clientSession.fetch("/api/catalog", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ secret: "TOP_SECRET_CODE_42" }),
    });
    expect(response.status).toBe(201);
    expect(response.headers.get("x-custom")).toBe("yes");
    expect(await response.json()).toEqual({
      echoed: "TOP_SECRET_CODE_42",
      path: "/api/catalog",
    });

    // Neither path nor payload appears in plaintext on the relay wire.
    const serializedWire = wireLog.map((e) => e.raw).join("\n");
    expect(serializedWire).not.toContain("TOP_SECRET_CODE_42");
    expect(serializedWire).not.toContain("/api/catalog");
  });

  it("streams SSE chunks and propagates AbortSignal to the host", async () => {
    const hostData = await makeHostIdentity();
    let hostAborted = false;
    const { clientSession } = wirePair({
      hostData,
      handleHttp: async (_req, signal) => {
        const encoder = new TextEncoder();
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(encoder.encode("data: one\n\n"));
            const timer = setTimeout(() => {
              controller.enqueue(encoder.encode("data: two\n\n"));
            }, 30);
            signal.addEventListener("abort", () => {
              hostAborted = true;
              clearTimeout(timer);
              try {
                controller.close();
              } catch {
                // Already closed.
              }
            });
          },
        });
        return new Response(stream, {
          headers: { "content-type": "text/event-stream" },
        });
      },
    });

    const abortController = new AbortController();
    const res = await clientSession.fetch("/api/chat", {
      method: "POST",
      signal: abortController.signal,
    });
    const reader = res.body.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toBe("data: one\n\n");

    abortController.abort();
    await new Promise((r) => setTimeout(r, 40));
    expect(hostAborted).toBe(true);
  });

  it("releases the abort listener when a response reader cancels", async () => {
    const hostData = await makeHostIdentity();
    const { clientSession } = wirePair({
      hostData,
      handleHttp: async (_request, signal) =>
        new Response(
          new ReadableStream({
            start(controller) {
              signal.addEventListener("abort", () => controller.close(), {
                once: true,
              });
            },
          }),
        ),
    });
    const { signal } = new AbortController();
    const response = await clientSession.fetch("/stream", { signal });
    expect(getEventListeners(signal, "abort")).toHaveLength(1);
    await response.body.cancel();
    expect(getEventListeners(signal, "abort")).toHaveLength(0);
  });

  it("chunks large binary request and response payloads", async () => {
    const hostData = await makeHostIdentity();
    const payload = new Uint8Array(300_000);
    for (let i = 0; i < payload.length; i += 1) payload[i] = i % 251;

    const { clientSession } = wirePair({
      hostData,
      handleHttp: async (req) => {
        const bytes = new Uint8Array(await req.arrayBuffer());
        return new Response(bytes, {
          headers: { "content-type": "application/octet-stream" },
        });
      },
    });

    const res = await clientSession.fetch("/api/upload", {
      method: "POST",
      body: payload,
    });
    const echoed = new Uint8Array(await res.arrayBuffer());
    expect(echoed.byteLength).toBe(payload.byteLength);
    expect(echoed[0]).toBe(payload[0]);
    expect(echoed[299_999]).toBe(payload[299_999]);
  });

  it("tunnels bidirectional WebSocket traffic for host-socket", async () => {
    const hostData = await makeHostIdentity();
    let hostClosed = false;
    const { clientSession } = wirePair({
      hostData,
      handleSocket: (path, client) => {
        expect(path).toBe("/api/host-socket");
        return {
          receive: (text) => client.send(`ack:${text}`),
          close: () => {
            hostClosed = true;
          },
        };
      },
    });

    const ws = clientSession.openSocket("/api/host-socket");
    const received = [];
    await new Promise((resolve) => {
      ws.onopen = () => ws.send("hello-terminal");
      ws.onmessage = (ev) => {
        received.push(ev.data);
        resolve();
      };
    });
    expect(received).toEqual(["ack:hello-terminal"]);

    ws.close(1000, "done");
    await new Promise((r) => setTimeout(r, 20));
    expect(hostClosed).toBe(true);
  });

  it("refuses connection when host signature is tampered (MITM protection)", async () => {
    const hostData = await makeHostIdentity();
    const { clientSession } = wirePair({
      hostData,
      interceptHostToClient: (frame) => {
        if (frame.t === "hello_ack") {
          return { ...frame, hostNonce: "tampered_nonce" };
        }
        return frame;
      },
    });

    await expect(clientSession.ready).rejects.toMatchObject({
      fatal: true,
      refusal: "identity",
      message: expect.stringMatching(/signature verification failed/i),
    });
  });

  it("refuses connection when host public key does not match pinned key", async () => {
    const hostData = await makeHostIdentity("host_pinned");
    const otherHost = await makeHostIdentity("host_pinned");
    const { clientSession } = wirePair({
      hostData,
      expectedIdentity: {
        hostId: "host_pinned",
        publicKey: otherHost.identity.publicKey,
      },
    });

    await expect(clientSession.ready).rejects.toMatchObject({
      fatal: true,
      refusal: "identity",
      message: expect.stringMatching(/public key does not match/i),
    });
  });

  it("refuses connection fatally when host speaks an unsupported protocol version", async () => {
    const hostData = await makeHostIdentity("host_future");
    hostData.descriptor = {
      ...hostData.descriptor,
      hostProtocolVersion: 999,
    };
    const { clientSession } = wirePair({ hostData });

    await expect(clientSession.ready).rejects.toMatchObject({
      fatal: true,
      refusal: "protocol",
      message: expect.stringMatching(/protocol 999/i),
    });
  });
});
