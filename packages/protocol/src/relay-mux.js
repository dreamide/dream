// @ts-check
// Multiplexed HTTP/SSE and WebSocket tunnel over the E2EE relay channel.
//
// Both client (browser or Electron desktop) and host (@dream/host) speak the
// exact same wire framing:
//   1. Unencrypted handshake frames (`hello` -> `hello_ack`) establish an
//      ephemeral X25519 shared secret authenticated by the host's persistent
//      Ed25519 identity key.
//   2. Encrypted frames (`enc`) carry monotonic AES-256-GCM packets whose
//      plaintext encodes `[metaLen][JSON meta][optional binary body]`.
//   3. Frame #1 from client is `verify`; frame #1 from host is `ready` (carrying
//      the host's descriptor). No HTTP or WS work starts until mutual verification
//      succeeds.

import { hostProtocolProblem, refused } from "./host-verification.js";
import {
  buildHandshakeTranscript,
  decodeMuxPacket,
  deriveSessionCipher,
  encodeMuxPacket,
  fingerprintPublicKey,
  generateEphemeralKeyPair,
  importEd25519PrivateKey,
  RELAY_E2EE_VERSION,
  randomNonce,
  signEd25519,
  verifyEd25519,
} from "./relay-crypto.js";

/** Max body bytes per encrypted chunk frame (128 KiB). */
const MAX_CHUNK_BYTES = 128 * 1024;
/** Handshake timeout on either side. */
const DEFAULT_HANDSHAKE_TIMEOUT_MS = 15_000;

/**
 * @typedef {{
 *   hostId: string,
 *   publicKey?: string | null,
 *   fingerprint?: string | null,
 * }} ExpectedHostIdentity
 */

/**
 * @typedef {{
 *   hostId: string,
 *   fingerprint: string,
 *   publicKey: string,
 *   version: string | null,
 *   hostProtocolVersion: number,
 *   capabilities: string[],
 * }} VerifiedRelayHost
 */

/**
 * @typedef {{
 *   readonly readyState: number,
 *   send: (data: string) => void,
 *   close: (code?: number, reason?: string) => void,
 *   addEventListener: (type: "open" | "message" | "close" | "error", listener: (event: any) => void) => void,
 *   removeEventListener: (type: "open" | "message" | "close" | "error", listener: (event: any) => void) => void,
 *   onopen: ((event: any) => void) | null,
 *   onmessage: ((event: any) => void) | null,
 *   onclose: ((event: any) => void) | null,
 *   onerror: ((event: any) => void) | null,
 * }} TunneledWebSocket
 */

/** @param {HeadersInit | undefined} headers */
const headersToPairs = (headers) => {
  /** @type {[string, string][]} */
  const pairs = [];
  if (!headers) return pairs;
  new Headers(headers).forEach((value, key) => {
    pairs.push([key, value]);
  });
  return pairs;
};

/** @param {BodyInit | null | undefined} body */
async function readRequestBodyBytes(body) {
  if (body === null || body === undefined) return null;
  if (typeof body === "string") return new TextEncoder().encode(body);
  if (body instanceof Uint8Array) return body;
  if (body instanceof ArrayBuffer) return new Uint8Array(body);
  if (ArrayBuffer.isView(body)) {
    return new Uint8Array(body.buffer, body.byteOffset, body.byteLength);
  }
  const res = new Response(body);
  return new Uint8Array(await res.arrayBuffer());
}

/**
 * Creates a client-side E2EE multiplexed session over a single relay transport.
 *
 * @param {{
 *   machineId: string,
 *   expectedIdentity?: ExpectedHostIdentity | null,
 *   sendFrame: (frame: Record<string, unknown>) => void,
 *   onClose?: (reason?: Error) => void,
 *   handshakeTimeoutMs?: number,
 * }} options
 */
export function createRelayClientSession({
  machineId,
  expectedIdentity = null,
  sendFrame,
  onClose = () => {},
  handshakeTimeoutMs = DEFAULT_HANDSHAKE_TIMEOUT_MS,
}) {
  /** @type {Awaited<ReturnType<typeof deriveSessionCipher>> | null} */
  let cipher = null;
  /** @type {VerifiedRelayHost | null} */
  let hostDescriptor = null;
  let closed = false;
  let nextStreamId = 1;
  /** Strict sequential send queue so AES-GCM seq numbers leave in order. */
  let sendChain = Promise.resolve();
  /** Strict sequential receive queue so AES-GCM seq numbers decrypt in order. */
  let recvChain = Promise.resolve();

  /** @type {Map<number, {
   *   resolveResponse: (res: Response) => void,
   *   rejectResponse: (err: Error) => void,
   *   settled: boolean,
   *   controller: ReadableStreamDefaultController<Uint8Array> | null,
   *   signal?: AbortSignal | null,
   *   onAbort?: () => void,
   * }>} */
  const pendingHttp = new Map();

  /** @type {Map<number, {
   *   emit: (type: "open" | "message" | "close" | "error", event: any) => void,
   *   setState: (state: number) => void,
   * }>} */
  const openSockets = new Map();

  /** @type {(host: VerifiedRelayHost) => void} */
  let resolveReady = () => {};
  /** @type {(err: Error) => void} */
  let rejectReady = () => {};
  /** @type {Promise<VerifiedRelayHost>} */
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  // Prevent unhandled rejection if closed before caller awaits `ready`.
  ready.catch(() => {});

  /** @type {{ nonce: string, keyPair: Awaited<ReturnType<typeof generateEphemeralKeyPair>> } | null} */
  let handshakeState = null;

  const failAll = (/** @type {Error} */ error) => {
    if (closed) return;
    closed = true;
    clearTimeout(handshakeTimer);
    rejectReady(error);
    for (const [id, entry] of pendingHttp) {
      if (entry.signal && entry.onAbort) {
        entry.signal.removeEventListener("abort", entry.onAbort);
      }
      if (!entry.settled) {
        entry.settled = true;
        entry.rejectResponse(error);
      } else if (entry.controller) {
        try {
          entry.controller.error(error);
        } catch {
          // Stream already closed.
        }
      }
      pendingHttp.delete(id);
    }
    for (const [id, sock] of openSockets) {
      sock.setState(3);
      sock.emit("close", {
        code: 1006,
        reason: error.message,
        wasClean: false,
      });
      openSockets.delete(id);
    }
    onClose(error);
  };

  const handshakeTimer = setTimeout(() => {
    failAll(new Error("Timed out establishing encrypted relay session."));
  }, handshakeTimeoutMs);

  /**
   * Encrypts and sends one mux packet in strict sequence order.
   * @param {Record<string, unknown>} meta
   * @param {Uint8Array | null} [body]
   */
  const sendEncrypted = (meta, body = null) => {
    const task = sendChain.then(async () => {
      if (closed || !cipher) throw new Error("Relay session is not ready.");
      const packet = encodeMuxPacket(meta, body);
      const encrypted = await cipher.encrypt(packet);
      if (closed) return;
      sendFrame({ t: "enc", seq: encrypted.seq, ct: encrypted.ct });
    });
    sendChain = task.catch(() => {});
    return task;
  };

  const startHandshake = async () => {
    try {
      const keyPair = await generateEphemeralKeyPair();
      const nonce = randomNonce(32);
      handshakeState = { nonce, keyPair };
      if (closed) return;
      sendFrame({
        t: "hello",
        v: RELAY_E2EE_VERSION,
        machineId,
        clientPub: keyPair.publicKeyBase64,
        clientNonce: nonce,
      });
    } catch (error) {
      failAll(error instanceof Error ? error : new Error(String(error)));
    }
  };

  const handleHelloAck = async (/** @type {Record<string, any>} */ frame) => {
    if (!handshakeState || cipher) {
      throw new Error("Unexpected hello_ack frame.");
    }
    if (frame.v !== RELAY_E2EE_VERSION) {
      throw refused(
        "protocol",
        `Unsupported relay encryption version: ${frame.v}`,
      );
    }
    const { hostId, hostPublicKey, hostPub, hostNonce, sig } = frame;
    if (
      typeof hostId !== "string" ||
      typeof hostPublicKey !== "string" ||
      typeof hostPub !== "string" ||
      typeof hostNonce !== "string" ||
      typeof sig !== "string"
    ) {
      throw new Error("Malformed host handshake response.");
    }
    if (hostId !== machineId) {
      throw refused(
        "identity",
        "Host identity does not match requested machine.",
      );
    }
    const computedFingerprint = await fingerprintPublicKey(hostPublicKey);
    if (expectedIdentity) {
      if (expectedIdentity.hostId && expectedIdentity.hostId !== hostId) {
        throw refused(
          "identity",
          "Connected host ID does not match pinned host.",
        );
      }
      if (
        expectedIdentity.publicKey &&
        expectedIdentity.publicKey !== hostPublicKey
      ) {
        throw refused(
          "identity",
          "Connected host public key does not match pinned host.",
        );
      }
      if (
        expectedIdentity.fingerprint &&
        expectedIdentity.fingerprint !== computedFingerprint
      ) {
        throw refused(
          "identity",
          "Connected host fingerprint does not match pinned host.",
        );
      }
    }

    const transcript = buildHandshakeTranscript({
      machineId,
      clientNonce: handshakeState.nonce,
      hostNonce,
      clientPub: handshakeState.keyPair.publicKeyBase64,
      hostPub,
    });
    const signatureValid = await verifyEd25519(hostPublicKey, sig, transcript);
    if (!signatureValid) {
      throw refused(
        "identity",
        "Host identity signature verification failed. Connection refused.",
      );
    }

    cipher = await deriveSessionCipher({
      ownPrivateKey: handshakeState.keyPair.privateKey,
      peerPublicKeyBase64: hostPub,
      transcript,
      role: "client",
    });
    hostDescriptor = {
      hostId,
      fingerprint: computedFingerprint,
      publicKey: hostPublicKey,
      version: null,
      hostProtocolVersion: 1,
      capabilities: [],
    };
    await sendEncrypted({
      op: "verify",
      machineId,
      clientNonce: handshakeState.nonce,
      hostNonce,
    });
  };

  const handlePacket = (
    /** @type {Record<string, any>} */ meta,
    /** @type {Uint8Array} */ body,
  ) => {
    switch (meta.op) {
      case "ready": {
        if (!hostDescriptor) {
          throw new Error("Received ready before handshake completed.");
        }
        clearTimeout(handshakeTimer);
        const hostProtocolVersion =
          typeof meta.hostProtocolVersion === "number"
            ? meta.hostProtocolVersion
            : 1;
        const protocolProblem = hostProtocolProblem(hostProtocolVersion);
        if (protocolProblem) {
          throw refused("protocol", protocolProblem);
        }
        hostDescriptor = {
          ...hostDescriptor,
          version: typeof meta.version === "string" ? meta.version : null,
          hostProtocolVersion,
          capabilities: Array.isArray(meta.capabilities)
            ? meta.capabilities
            : [],
        };
        resolveReady(hostDescriptor);
        return;
      }
      case "http_res": {
        const entry = pendingHttp.get(meta.id);
        if (!entry || entry.settled) return;
        const status = Number(meta.status) || 200;
        const statusText =
          typeof meta.statusText === "string" ? meta.statusText : "";
        const headers = new Headers(
          Array.isArray(meta.headers) ? meta.headers : [],
        );
        const nullBodyStatus =
          status === 101 || status === 204 || status === 205 || status === 304;
        if (nullBodyStatus) {
          entry.settled = true;
          if (entry.signal && entry.onAbort) {
            entry.signal.removeEventListener("abort", entry.onAbort);
          }
          pendingHttp.delete(meta.id);
          entry.resolveResponse(
            new Response(null, { status, statusText, headers }),
          );
          return;
        }
        const stream = new ReadableStream({
          start(controller) {
            entry.controller = controller;
          },
          cancel() {
            if (pendingHttp.has(meta.id)) {
              pendingHttp.delete(meta.id);
              void sendEncrypted({ op: "http_abort", id: meta.id }).catch(
                () => {},
              );
            }
          },
        });
        entry.settled = true;
        entry.resolveResponse(
          new Response(stream, { status, statusText, headers }),
        );
        return;
      }
      case "http_chunk": {
        const entry = pendingHttp.get(meta.id);
        if (!entry?.controller) return;
        if (body.byteLength > 0) {
          entry.controller.enqueue(new Uint8Array(body));
        }
        return;
      }
      case "http_end": {
        const entry = pendingHttp.get(meta.id);
        if (!entry) return;
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener("abort", entry.onAbort);
        }
        pendingHttp.delete(meta.id);
        if (entry.controller) {
          try {
            entry.controller.close();
          } catch {
            // Already closed.
          }
        }
        return;
      }
      case "http_err": {
        const entry = pendingHttp.get(meta.id);
        if (!entry) return;
        if (entry.signal && entry.onAbort) {
          entry.signal.removeEventListener("abort", entry.onAbort);
        }
        pendingHttp.delete(meta.id);
        const err = new Error(
          typeof meta.message === "string"
            ? meta.message
            : "Remote host request failed.",
        );
        if (!entry.settled) {
          entry.settled = true;
          entry.rejectResponse(err);
        } else if (entry.controller) {
          try {
            entry.controller.error(err);
          } catch {
            // Already closed.
          }
        }
        return;
      }
      case "ws_opened": {
        const sock = openSockets.get(meta.id);
        if (!sock) return;
        sock.setState(1);
        sock.emit("open", {});
        return;
      }
      case "ws_msg": {
        const sock = openSockets.get(meta.id);
        if (!sock) return;
        sock.emit("message", { data: meta.data });
        return;
      }
      case "ws_close": {
        const sock = openSockets.get(meta.id);
        if (!sock) return;
        openSockets.delete(meta.id);
        sock.setState(3);
        sock.emit("close", {
          code: typeof meta.code === "number" ? meta.code : 1000,
          reason: typeof meta.reason === "string" ? meta.reason : "",
          wasClean: true,
        });
        return;
      }
      case "ping": {
        void sendEncrypted({ op: "pong", ts: meta.ts }).catch(() => {});
        return;
      }
      default:
        return;
    }
  };

  void startHandshake();

  return {
    ready,

    getHostDescriptor: () => hostDescriptor,

    /** Feeds one parsed JSON control/encrypted frame from the relay WS. */
    receiveFrame(/** @type {Record<string, any>} */ frame) {
      if (closed) return;
      recvChain = recvChain
        .then(async () => {
          if (closed) return;
          if (frame?.t === "hello_ack") {
            await handleHelloAck(frame);
            return;
          }
          if (frame?.t === "enc") {
            if (!cipher) throw new Error("Encrypted frame before handshake.");
            const plain = await cipher.decrypt({
              seq: frame.seq,
              ct: frame.ct,
            });
            const { meta, body } = decodeMuxPacket(plain);
            handlePacket(meta, body);
            return;
          }
          if (frame?.t === "error") {
            throw new Error(
              typeof frame.message === "string"
                ? frame.message
                : "Relay error.",
            );
          }
        })
        .catch((error) => {
          failAll(error instanceof Error ? error : new Error(String(error)));
        });
    },

    /**
     * Executes an HTTP/SSE request against the remote host over the E2EE tunnel.
     * @param {string} path
     * @param {RequestInit} [init]
     * @returns {Promise<Response>}
     */
    async fetch(path, init = {}) {
      await ready;
      if (closed) throw new Error("Relay session is closed.");
      const signal = init.signal ?? null;
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const id = nextStreamId++;
      const method = (init.method ?? "GET").toUpperCase();
      const headers = headersToPairs(init.headers);
      const bodyBytes = await readRequestBodyBytes(init.body);

      return new Promise((resolveResponse, rejectResponse) => {
        const entry = {
          resolveResponse,
          rejectResponse,
          settled: false,
          controller:
            /** @type {ReadableStreamDefaultController<Uint8Array> | null} */ (
              null
            ),
          signal,
          onAbort: () => {
            if (!pendingHttp.has(id)) return;
            pendingHttp.delete(id);
            const abortError = new DOMException("Aborted", "AbortError");
            if (!entry.settled) {
              entry.settled = true;
              entry.rejectResponse(abortError);
            } else if (entry.controller) {
              try {
                entry.controller.error(abortError);
              } catch {
                // Already closed.
              }
            }
            void sendEncrypted({ op: "http_abort", id }).catch(() => {});
          },
        };
        pendingHttp.set(id, entry);
        if (signal) {
          signal.addEventListener("abort", entry.onAbort, { once: true });
        }

        void (async () => {
          if (!bodyBytes || bodyBytes.byteLength <= MAX_CHUNK_BYTES) {
            await sendEncrypted(
              { op: "http_req", id, method, path, headers, hasMore: false },
              bodyBytes,
            );
            return;
          }
          await sendEncrypted(
            { op: "http_req", id, method, path, headers, hasMore: true },
            bodyBytes.subarray(0, MAX_CHUNK_BYTES),
          );
          for (
            let offset = MAX_CHUNK_BYTES;
            offset < bodyBytes.byteLength;
            offset += MAX_CHUNK_BYTES
          ) {
            if (closed || !pendingHttp.has(id)) return;
            await sendEncrypted(
              { op: "http_req_chunk", id },
              bodyBytes.subarray(offset, offset + MAX_CHUNK_BYTES),
            );
          }
          if (!closed && pendingHttp.has(id)) {
            await sendEncrypted({ op: "http_req_end", id });
          }
        })().catch((error) => {
          if (!pendingHttp.has(id)) return;
          if (signal) signal.removeEventListener("abort", entry.onAbort);
          pendingHttp.delete(id);
          if (!entry.settled) {
            entry.settled = true;
            rejectResponse(
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        });
      });
    },

    /**
     * Opens a tunneled WebSocket channel (e.g. `/api/host-socket`) over the
     * E2EE relay session.
     * @param {string} path
     * @returns {TunneledWebSocket}
     */
    openSocket(path) {
      const id = nextStreamId++;
      let readyState = 0; // CONNECTING
      /** @type {Record<string, Set<(ev: any) => void>>} */
      const listeners = {
        open: new Set(),
        message: new Set(),
        close: new Set(),
        error: new Set(),
      };
      /** @type {TunneledWebSocket} */
      const socket = {
        get readyState() {
          return readyState;
        },
        onopen: null,
        onmessage: null,
        onclose: null,
        onerror: null,
        addEventListener(type, listener) {
          listeners[type]?.add(listener);
        },
        removeEventListener(type, listener) {
          listeners[type]?.delete(listener);
        },
        send(data) {
          if (readyState !== 1) return;
          void sendEncrypted({ op: "ws_msg", id, data: String(data) }).catch(
            () => {},
          );
        },
        close(code = 1000, reason = "") {
          if (readyState >= 2) return;
          readyState = 3;
          openSockets.delete(id);
          void sendEncrypted({ op: "ws_close", id, code, reason }).catch(
            () => {},
          );
          emit("close", { code, reason, wasClean: true });
        },
      };
      const emit = (
        /** @type {"open" | "message" | "close" | "error"} */ type,
        /** @type {any} */ event,
      ) => {
        const handler = socket[`on${type}`];
        if (typeof handler === "function") handler(event);
        for (const listener of [...(listeners[type] ?? [])]) {
          listener(event);
        }
      };

      openSockets.set(id, {
        emit,
        setState: (state) => {
          readyState = state;
        },
      });

      void ready
        .then(() => {
          if (closed || !openSockets.has(id)) return;
          return sendEncrypted({ op: "ws_open", id, path });
        })
        .catch((/** @type {unknown} */ error) => {
          if (!openSockets.has(id)) return;
          openSockets.delete(id);
          readyState = 3;
          emit("error", { error });
          emit("close", {
            code: 1006,
            reason: error instanceof Error ? error.message : String(error),
            wasClean: false,
          });
        });

      return socket;
    },

    close(reason = "Relay session closed.") {
      failAll(new Error(reason));
    },
  };
}

/**
 * Creates a host-side E2EE multiplexed session for one remote client connection.
 *
 * @param {{
 *   identity: { hostId: string, publicKey: string, fingerprint: string },
 *   privateKeyPem: string,
 *   descriptor: {
 *     hostId: string,
 *     fingerprint: string,
 *     version: string | null,
 *     hostProtocolVersion: number,
 *     capabilities: readonly string[],
 *   },
 *   handleHttp: (request: Request, signal: AbortSignal) => Promise<Response>,
 *   handleSocket: (
 *     path: string,
 *     client: { send: (text: string) => void, close: (code?: number, reason?: string) => void },
 *   ) => { receive: (text: string) => void, close: () => void },
 *   sendFrame: (frame: Record<string, unknown>) => void,
 *   onClose?: () => void,
 * }} options
 */
export function createRelayHostSession({
  identity,
  privateKeyPem,
  descriptor,
  handleHttp,
  handleSocket,
  sendFrame,
  onClose = () => {},
}) {
  /** @type {Awaited<ReturnType<typeof deriveSessionCipher>> | null} */
  let cipher = null;
  let verified = false;
  let closed = false;
  let expectedVerify =
    /** @type {{ machineId: string, clientNonce: string, hostNonce: string } | null} */ (
      null
    );
  let sendChain = Promise.resolve();
  let recvChain = Promise.resolve();

  /** @type {Map<number, AbortController>} */
  const activeHttp = new Map();
  /** @type {Map<number, {
   *   method: string,
   *   path: string,
   *   headers: [string, string][],
   *   chunks: Uint8Array[],
   * }>} */
  const incomingBodies = new Map();
  /** @type {Map<number, { receive: (text: string) => void, close: () => void }>} */
  const activeSockets = new Map();

  const sendEncrypted = (
    /** @type {Record<string, unknown>} */ meta,
    /** @type {Uint8Array | null} */ body = null,
  ) => {
    const task = sendChain.then(async () => {
      if (closed || !cipher) return;
      const packet = encodeMuxPacket(meta, body);
      const encrypted = await cipher.encrypt(packet);
      if (closed) return;
      sendFrame({ t: "enc", seq: encrypted.seq, ct: encrypted.ct });
    });
    sendChain = task.catch(() => {});
    return task;
  };

  const close = () => {
    if (closed) return;
    closed = true;
    for (const controller of activeHttp.values()) {
      controller.abort();
    }
    activeHttp.clear();
    incomingBodies.clear();
    for (const sock of activeSockets.values()) {
      try {
        sock.close();
      } catch {
        // Already closed.
      }
    }
    activeSockets.clear();
    onClose();
  };

  /**
   * @param {number} id
   * @param {string} method
   * @param {string} path
   * @param {[string, string][]} headers
   * @param {Uint8Array | null} body
   */
  const dispatchHttp = (id, method, path, headers, body) => {
    const controller = new AbortController();
    activeHttp.set(id, controller);
    const hasBody =
      body !== null &&
      body.byteLength > 0 &&
      method !== "GET" &&
      method !== "HEAD";
    const requestUrl =
      path.startsWith("http://") || path.startsWith("https://")
        ? path
        : `http://dream.local${path.startsWith("/") ? path : `/${path}`}`;
    const request = new Request(requestUrl, {
      method,
      headers,
      body: hasBody ? new Uint8Array(body) : undefined,
      signal: controller.signal,
    });

    void (async () => {
      try {
        const response = await handleHttp(request, controller.signal);
        if (closed || controller.signal.aborted) {
          await response.body?.cancel().catch(() => {});
          return;
        }
        /** @type {[string, string][]} */
        const resHeaders = [];
        response.headers.forEach((value, key) => {
          resHeaders.push([key, value]);
        });
        await sendEncrypted({
          op: "http_res",
          id,
          status: response.status,
          statusText: response.statusText,
          headers: resHeaders,
        });
        if (!response.body) {
          await sendEncrypted({ op: "http_end", id });
          return;
        }
        const reader = response.body.getReader();
        try {
          for (;;) {
            const { done, value } = await reader.read();
            if (closed || controller.signal.aborted) {
              await reader.cancel().catch(() => {});
              return;
            }
            if (done) break;
            if (value && value.byteLength > 0) {
              for (
                let offset = 0;
                offset < value.byteLength;
                offset += MAX_CHUNK_BYTES
              ) {
                if (closed || controller.signal.aborted) return;
                await sendEncrypted(
                  { op: "http_chunk", id },
                  value.subarray(offset, offset + MAX_CHUNK_BYTES),
                );
              }
            }
          }
          if (!closed && !controller.signal.aborted) {
            await sendEncrypted({ op: "http_end", id });
          }
        } finally {
          reader.releaseLock();
        }
      } catch (error) {
        if (!closed && !controller.signal.aborted) {
          await sendEncrypted({
            op: "http_err",
            id,
            message:
              error instanceof Error
                ? error.message
                : "Host failed to handle request.",
          });
        }
      } finally {
        activeHttp.delete(id);
      }
    })();
  };

  const handleHello = async (/** @type {Record<string, any>} */ frame) => {
    if (cipher) throw new Error("Duplicate hello frame.");
    if (frame.v !== RELAY_E2EE_VERSION) {
      throw new Error(`Unsupported relay encryption version: ${frame.v}`);
    }
    const { machineId, clientPub, clientNonce } = frame;
    if (
      machineId !== identity.hostId ||
      typeof clientPub !== "string" ||
      typeof clientNonce !== "string"
    ) {
      throw new Error("Invalid client hello frame.");
    }
    const ephemeral = await generateEphemeralKeyPair();
    const hostNonce = randomNonce(32);
    const transcript = buildHandshakeTranscript({
      machineId: identity.hostId,
      clientNonce,
      hostNonce,
      clientPub,
      hostPub: ephemeral.publicKeyBase64,
    });
    const signingKey = await importEd25519PrivateKey(privateKeyPem);
    const sig = await signEd25519(signingKey, transcript);
    cipher = await deriveSessionCipher({
      ownPrivateKey: ephemeral.privateKey,
      peerPublicKeyBase64: clientPub,
      transcript,
      role: "host",
    });
    expectedVerify = { machineId: identity.hostId, clientNonce, hostNonce };
    sendFrame({
      t: "hello_ack",
      v: RELAY_E2EE_VERSION,
      hostId: identity.hostId,
      hostPublicKey: identity.publicKey,
      fingerprint: identity.fingerprint,
      hostPub: ephemeral.publicKeyBase64,
      hostNonce,
      sig,
    });
  };

  const handlePacket = async (
    /** @type {Record<string, any>} */ meta,
    /** @type {Uint8Array} */ body,
  ) => {
    if (!verified) {
      if (
        meta.op !== "verify" ||
        !expectedVerify ||
        meta.machineId !== expectedVerify.machineId ||
        meta.clientNonce !== expectedVerify.clientNonce ||
        meta.hostNonce !== expectedVerify.hostNonce
      ) {
        throw new Error("Client failed E2EE session verification.");
      }
      verified = true;
      await sendEncrypted({
        op: "ready",
        hostId: descriptor.hostId,
        fingerprint: descriptor.fingerprint,
        version: descriptor.version,
        hostProtocolVersion: descriptor.hostProtocolVersion,
        capabilities: [...descriptor.capabilities],
      });
      return;
    }

    switch (meta.op) {
      case "http_req": {
        const id = Number(meta.id);
        const method = typeof meta.method === "string" ? meta.method : "GET";
        const path = typeof meta.path === "string" ? meta.path : "/";
        const headers = Array.isArray(meta.headers) ? meta.headers : [];
        if (meta.hasMore) {
          incomingBodies.set(id, {
            method,
            path,
            headers,
            chunks: body.byteLength > 0 ? [new Uint8Array(body)] : [],
          });
        } else {
          dispatchHttp(
            id,
            method,
            path,
            headers,
            body.byteLength > 0 ? body : null,
          );
        }
        return;
      }
      case "http_req_chunk": {
        const entry = incomingBodies.get(Number(meta.id));
        if (entry && body.byteLength > 0) {
          entry.chunks.push(new Uint8Array(body));
        }
        return;
      }
      case "http_req_end": {
        const id = Number(meta.id);
        const entry = incomingBodies.get(id);
        if (!entry) return;
        incomingBodies.delete(id);
        const total = entry.chunks.reduce((sum, c) => sum + c.byteLength, 0);
        const combined = new Uint8Array(total);
        let offset = 0;
        for (const chunk of entry.chunks) {
          combined.set(chunk, offset);
          offset += chunk.byteLength;
        }
        dispatchHttp(id, entry.method, entry.path, entry.headers, combined);
        return;
      }
      case "http_abort": {
        const id = Number(meta.id);
        incomingBodies.delete(id);
        const controller = activeHttp.get(id);
        if (controller) {
          controller.abort();
          activeHttp.delete(id);
        }
        return;
      }
      case "ws_open": {
        const id = Number(meta.id);
        const path = typeof meta.path === "string" ? meta.path : "";
        const handle = handleSocket(path, {
          send: (text) => {
            if (!closed && activeSockets.has(id)) {
              void sendEncrypted({ op: "ws_msg", id, data: text });
            }
          },
          close: (code = 1000, reason = "") => {
            if (activeSockets.delete(id) && !closed) {
              void sendEncrypted({ op: "ws_close", id, code, reason });
            }
          },
        });
        activeSockets.set(id, handle);
        await sendEncrypted({ op: "ws_opened", id });
        return;
      }
      case "ws_msg": {
        const handle = activeSockets.get(Number(meta.id));
        if (handle && typeof meta.data === "string") {
          handle.receive(meta.data);
        }
        return;
      }
      case "ws_close": {
        const id = Number(meta.id);
        const handle = activeSockets.get(id);
        if (handle) {
          activeSockets.delete(id);
          handle.close();
        }
        return;
      }
      case "ping": {
        await sendEncrypted({ op: "pong", ts: meta.ts });
        return;
      }
      default:
        return;
    }
  };

  return {
    receiveFrame(/** @type {Record<string, any>} */ frame) {
      if (closed) return;
      recvChain = recvChain
        .then(async () => {
          if (closed) return;
          if (frame?.t === "hello") {
            await handleHello(frame);
            return;
          }
          if (frame?.t === "enc") {
            if (!cipher) throw new Error("Encrypted frame before handshake.");
            const plain = await cipher.decrypt({
              seq: frame.seq,
              ct: frame.ct,
            });
            const { meta, body } = decodeMuxPacket(plain);
            await handlePacket(meta, body);
          }
        })
        .catch((error) => {
          if (!closed) {
            sendFrame({
              t: "error",
              message:
                error instanceof Error ? error.message : "Relay session error.",
            });
          }
          close();
        });
    },
    close,
  };
}
