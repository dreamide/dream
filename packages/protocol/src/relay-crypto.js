// @ts-check
// End-to-end encryption primitives for the Dream Relay tunnel.
//
// Uses WebCrypto (globalThis.crypto.subtle) exclusively so the exact same code
// runs in Node (packages/host, Electron main) and browsers (the web client):
//   - X25519 ephemeral ECDH per client↔host session for forward secrecy
//   - Ed25519 host identity signature over the handshake transcript so the
//     relay cannot impersonate a host or MITM the key exchange
//   - HKDF-SHA256 deriving directional AES-256-GCM keys (client→host, host→client)
//   - Strictly monotonic 64-bit sequence numbers bound as both IV and AAD so
//     frames cannot be replayed, reordered, or reflected across directions.

export const RELAY_E2EE_VERSION = 1;
const HANDSHAKE_DOMAIN = "dream-relay-e2ee-v1";
const INFO_C2H = new TextEncoder().encode("dream-relay-c2h-v1");
const INFO_H2C = new TextEncoder().encode("dream-relay-h2c-v1");
const PREFIX_C2H = new Uint8Array([0x43, 0x32, 0x48, RELAY_E2EE_VERSION]);
const PREFIX_H2C = new Uint8Array([0x48, 0x32, 0x43, RELAY_E2EE_VERSION]);
const TEXT_ENCODER = new TextEncoder();
const TEXT_DECODER = new TextDecoder();

/** @param {Uint8Array} bytes */
export function toBase64(bytes) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    const slice = bytes.subarray(offset, offset + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

/** @param {string} base64 */
export function fromBase64(base64) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Strips PEM armor and returns DER bytes. Accepts either PEM or raw base64.
 * @param {string} pemOrBase64
 */
export function pemToDer(pemOrBase64) {
  const cleaned = pemOrBase64
    .replace(/-----BEGIN [^-]+-----/g, "")
    .replace(/-----END [^-]+-----/g, "")
    .replace(/\s+/g, "");
  return fromBase64(cleaned);
}

/**
 * Computes `SHA256:<base64-no-pad>` over an SPKI DER public key (base64),
 * matching `packages/host/src/host/identity.js`'s `fingerprintOf`.
 * @param {string} spkiBase64
 * @returns {Promise<string>}
 */
export async function fingerprintPublicKey(spkiBase64) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    fromBase64(spkiBase64),
  );
  return `SHA256:${toBase64(new Uint8Array(digest)).replace(/=+$/, "")}`;
}

/** Generates `length` cryptographically random bytes encoded as base64. */
export function randomNonce(length = 32) {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return toBase64(bytes);
}

/**
 * Canonical transcript bytes signed by the host's Ed25519 identity key and
 * used as HKDF salt for session key derivation.
 * @param {{
 *   machineId: string,
 *   clientNonce: string,
 *   hostNonce: string,
 *   clientPub: string,
 *   hostPub: string,
 * }} parts
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function buildHandshakeTranscript({
  machineId,
  clientNonce,
  hostNonce,
  clientPub,
  hostPub,
}) {
  return /** @type {Uint8Array<ArrayBuffer>} */ (
    TEXT_ENCODER.encode(
      [
        HANDSHAKE_DOMAIN,
        machineId,
        clientNonce,
        hostNonce,
        clientPub,
        hostPub,
      ].join("\n"),
    )
  );
}

/**
 * Generates an ephemeral X25519 key pair and exports its public key (SPKI base64).
 */
export async function generateEphemeralKeyPair() {
  const pair = /** @type {CryptoKeyPair} */ (
    await globalThis.crypto.subtle.generateKey({ name: "X25519" }, true, [
      "deriveBits",
    ])
  );
  const publicSpki = new Uint8Array(
    await globalThis.crypto.subtle.exportKey("spki", pair.publicKey),
  );
  return {
    privateKey: pair.privateKey,
    publicKey: pair.publicKey,
    publicKeyBase64: toBase64(publicSpki),
  };
}

/**
 * Imports a host's persistent Ed25519 private key (PKCS8 PEM or base64).
 * @param {string} privateKeyPem
 */
export function importEd25519PrivateKey(privateKeyPem) {
  return globalThis.crypto.subtle.importKey(
    "pkcs8",
    pemToDer(privateKeyPem),
    { name: "Ed25519" },
    false,
    ["sign"],
  );
}

/**
 * Imports a host's persistent Ed25519 public key (SPKI base64).
 * @param {string} publicKeyBase64
 */
export function importEd25519PublicKey(publicKeyBase64) {
  return globalThis.crypto.subtle.importKey(
    "spki",
    fromBase64(publicKeyBase64),
    { name: "Ed25519" },
    false,
    ["verify"],
  );
}

/**
 * Signs `data` with an Ed25519 private key, returning base64 signature.
 * @param {CryptoKey} privateKey
 * @param {Uint8Array<ArrayBuffer>} data
 */
export async function signEd25519(privateKey, data) {
  const sig = await globalThis.crypto.subtle.sign("Ed25519", privateKey, data);
  return toBase64(new Uint8Array(sig));
}

/**
 * Verifies an Ed25519 signature (base64) over `data` against SPKI base64 public key.
 * @param {string} publicKeyBase64
 * @param {string} signatureBase64
 * @param {Uint8Array<ArrayBuffer>} data
 */
export async function verifyEd25519(publicKeyBase64, signatureBase64, data) {
  try {
    const key = await importEd25519PublicKey(publicKeyBase64);
    return await globalThis.crypto.subtle.verify(
      "Ed25519",
      key,
      fromBase64(signatureBase64),
      data,
    );
  } catch {
    return false;
  }
}

/**
 * Derives directional AES-256-GCM keys from X25519 ECDH and handshake transcript.
 * @param {{
 *   ownPrivateKey: CryptoKey,
 *   peerPublicKeyBase64: string,
 *   transcript: Uint8Array<ArrayBuffer>,
 *   role: "client" | "host",
 * }} options
 */
export async function deriveSessionCipher({
  ownPrivateKey,
  peerPublicKeyBase64,
  transcript,
  role,
}) {
  const peerPublicKey = await globalThis.crypto.subtle.importKey(
    "spki",
    fromBase64(peerPublicKeyBase64),
    { name: "X25519" },
    false,
    [],
  );
  const sharedBits = await globalThis.crypto.subtle.deriveBits(
    { name: "X25519", public: peerPublicKey },
    ownPrivateKey,
    256,
  );
  const ikm = await globalThis.crypto.subtle.importKey(
    "raw",
    sharedBits,
    "HKDF",
    false,
    ["deriveKey"],
  );
  const salt = new Uint8Array(
    await globalThis.crypto.subtle.digest("SHA-256", transcript),
  );
  const [c2hKey, h2cKey] = await Promise.all([
    globalThis.crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: INFO_C2H },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
    globalThis.crypto.subtle.deriveKey(
      { name: "HKDF", hash: "SHA-256", salt, info: INFO_H2C },
      ikm,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    ),
  ]);

  const sendKey = role === "client" ? c2hKey : h2cKey;
  const recvKey = role === "client" ? h2cKey : c2hKey;
  const sendPrefix = role === "client" ? PREFIX_C2H : PREFIX_H2C;
  const recvPrefix = role === "client" ? PREFIX_H2C : PREFIX_C2H;

  let sendSeq = 0;
  let recvSeq = 0;

  /**
   * @param {Uint8Array} prefix
   * @param {number} seq
   */
  const nonceFor = (prefix, seq) => {
    const iv = new Uint8Array(12);
    iv.set(prefix, 0);
    const view = new DataView(iv.buffer, iv.byteOffset, iv.byteLength);
    view.setBigUint64(4, BigInt(seq), false);
    return iv;
  };

  return {
    /**
     * Encrypts a binary payload with the next monotonic sequence number.
     * @param {Uint8Array<ArrayBuffer>} plaintext
     * @returns {Promise<{ seq: number, ct: string }>}
     */
    async encrypt(plaintext) {
      sendSeq += 1;
      const seq = sendSeq;
      const iv = nonceFor(sendPrefix, seq);
      const ciphertext = await globalThis.crypto.subtle.encrypt(
        { name: "AES-GCM", iv, additionalData: iv },
        sendKey,
        plaintext,
      );
      return { seq, ct: toBase64(new Uint8Array(ciphertext)) };
    },

    /**
     * Decrypts a frame, enforcing strictly monotonic sequence numbers.
     * @param {{ seq: number, ct: string }} frame
     * @returns {Promise<Uint8Array>}
     */
    async decrypt(frame) {
      if (
        !Number.isSafeInteger(frame?.seq) ||
        frame.seq !== recvSeq + 1 ||
        typeof frame.ct !== "string"
      ) {
        throw new Error(
          "Encrypted relay frame sequence mismatch or malformed frame.",
        );
      }
      recvSeq = frame.seq;
      const iv = nonceFor(recvPrefix, frame.seq);
      const plaintext = await globalThis.crypto.subtle.decrypt(
        { name: "AES-GCM", iv, additionalData: iv },
        recvKey,
        fromBase64(frame.ct),
      );
      return new Uint8Array(plaintext);
    },
  };
}

/**
 * Encodes a `{ meta, body? }` mux packet into binary `[4-byte BE metaLen][UTF-8 meta][body]`.
 * @param {Record<string, unknown>} meta
 * @param {Uint8Array | null} [body]
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function encodeMuxPacket(meta, body = null) {
  const metaBytes = TEXT_ENCODER.encode(JSON.stringify(meta));
  const bodyLen = body ? body.byteLength : 0;
  const buffer = new ArrayBuffer(4 + metaBytes.byteLength + bodyLen);
  const out = new Uint8Array(buffer);
  new DataView(buffer).setUint32(0, metaBytes.byteLength, false);
  out.set(metaBytes, 4);
  if (body && bodyLen > 0) out.set(body, 4 + metaBytes.byteLength);
  return out;
}

/**
 * Decodes a binary mux packet back into `{ meta, body }`.
 * @param {Uint8Array} packet
 * @returns {{ meta: Record<string, any>, body: Uint8Array }}
 */
export function decodeMuxPacket(packet) {
  if (packet.byteLength < 4) {
    throw new Error("Truncated relay mux packet.");
  }
  const view = new DataView(
    packet.buffer,
    packet.byteOffset,
    packet.byteLength,
  );
  const metaLen = view.getUint32(0, false);
  if (4 + metaLen > packet.byteLength) {
    throw new Error("Invalid relay mux packet header length.");
  }
  const meta = JSON.parse(TEXT_DECODER.decode(packet.subarray(4, 4 + metaLen)));
  const body = packet.subarray(4 + metaLen);
  return { meta, body };
}
