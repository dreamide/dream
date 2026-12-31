import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { createDeviceCredentials } from "./device-credentials.js";

const record = {
  origin: "https://host.example",
  token: "secret",
  hostId: "id",
  fingerprint: "SHA256:a",
};
/** An OS store that can only read what was encrypted with `key`. */
const store = (key) => ({
  isEncryptionAvailable: () => true,
  encryptString: (text) => Buffer.from(`${key}:${text}`),
  decryptString: (bytes) => {
    const text = bytes.toString();
    if (!text.startsWith(`${key}:`)) throw new Error("Cannot decrypt.");
    return text.slice(key.length + 1);
  },
});
const setup = (onTestFinished) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "dream-credentials-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  return path.join(root, "devices");
};

test("credentials that cannot be decrypted ask for a new pairing, which replaces them", ({
  onTestFinished,
}) => {
  const file = setup(onTestFinished);
  const lost = createDeviceCredentials({
    file,
    safeStorage: store("old"),
  }).put(record);
  const credentials = createDeviceCredentials({
    file,
    safeStorage: store("new"),
  });
  expect(() => credentials.get(lost)).toThrow(
    expect.objectContaining({ refusal: "unauthorized" }),
  );
  expect(credentials.matching(record.origin)).toBeNull();
  expect(() => credentials.check()).not.toThrow();
  expect(credentials.get(credentials.put(record))).toEqual(record);
  // The old file is set aside, in case its key comes back.
  expect(existsSync(`${file}.unreadable`)).toBe(true);
});

test("pairing is refused while the OS store is locked, and keeps the file", ({
  onTestFinished,
}) => {
  const file = setup(onTestFinished);
  writeFileSync(file, "kept");
  const credentials = createDeviceCredentials({
    file,
    safeStorage: { ...store("old"), isEncryptionAvailable: () => false },
  });
  expect(() => credentials.check()).toThrow("Unlock the OS credential store");
  expect(() => credentials.put(record)).toThrow();
  expect(existsSync(`${file}.unreadable`)).toBe(false);
});
