import { verify } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { hostProofMessage } from "@dream/protocol/host-proof.js";
import { afterAll, describe, expect, test } from "vitest";
import {
  createHostProofSigner,
  HOST_IDENTITY_FILE,
  hostIdentityFileFor,
  loadHostIdentity,
  readHostPrivateKeyPem,
} from "./identity.js";

const tmpDir = mkdtempSync(path.join(os.tmpdir(), "dream-host-identity-"));

afterAll(() => {
  rmSync(tmpDir, { force: true, recursive: true });
});

describe("hostIdentityFileFor", () => {
  test("uses host-identity.json beside dream.db for the default database", () => {
    const dbPath = path.join(tmpDir, "dream.db");
    expect(hostIdentityFileFor(dbPath)).toBe(
      path.join(tmpDir, HOST_IDENTITY_FILE),
    );
  });

  test("scopes custom databases like dev.db to <database>.host-identity.json", () => {
    const dbPath = path.join(tmpDir, "dev.db");
    expect(hostIdentityFileFor(dbPath)).toBe(
      path.join(tmpDir, `dev.db.${HOST_IDENTITY_FILE}`),
    );
  });
});

describe("per-database host identities", () => {
  test("gives dream.db and dev.db in the same data directory distinct persistent identities", () => {
    const defaultFile = hostIdentityFileFor(path.join(tmpDir, "dream.db"));
    const devFile = hostIdentityFileFor(path.join(tmpDir, "dev.db"));

    const defaultIdentity = loadHostIdentity(defaultFile);
    const devIdentity = loadHostIdentity(devFile);

    expect(existsSync(defaultFile)).toBe(true);
    expect(existsSync(devFile)).toBe(true);
    expect(devIdentity.hostId).not.toBe(defaultIdentity.hostId);
    expect(devIdentity.publicKey).not.toBe(defaultIdentity.publicKey);
    expect(devIdentity.fingerprint).not.toBe(defaultIdentity.fingerprint);

    // Reloading returns the same persisted identities.
    expect(loadHostIdentity(defaultFile)).toEqual(defaultIdentity);
    expect(loadHostIdentity(devFile)).toEqual(devIdentity);

    // Each identity signs valid proofs with its own private key.
    expect(readHostPrivateKeyPem(devFile)).not.toBe(
      readHostPrivateKeyPem(defaultFile),
    );
    const signer = createHostProofSigner(devFile);
    const proof = signer({
      audience: "relay",
      host: {
        fingerprint: devIdentity.fingerprint,
        hostId: devIdentity.hostId,
      },
      nonce: "nonce-123",
    });
    const pubDer = Buffer.from(devIdentity.publicKey, "base64");
    const valid = verify(
      null,
      Buffer.from(
        hostProofMessage({
          audience: proof.audience,
          host: proof.host,
          nonce: proof.nonce,
        }),
      ),
      { format: "der", key: pubDer, type: "spki" },
      Buffer.from(proof.signature, "base64"),
    );
    expect(valid).toBe(true);
  });
});
