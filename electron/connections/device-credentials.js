// Device grants are private desktop state, deliberately outside workspace
// serialization. Electron's OS-backed encryption must be available.
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export function createDeviceCredentials({ file, safeStorage }) {
  const available = () => {
    if (
      !safeStorage.isEncryptionAvailable() ||
      safeStorage.getSelectedStorageBackend?.() === "basic_text"
    )
      throw new Error(
        "Unlock the OS credential store before pairing this desktop.",
      );
  };
  /** The saved records; null when this desktop can no longer decrypt them. */
  const readable = () => {
    available();
    let encrypted;
    try {
      encrypted = readFileSync(file);
    } catch (error) {
      if (error.code === "ENOENT") return {};
      throw error;
    }
    try {
      return JSON.parse(safeStorage.decryptString(encrypted));
    } catch {
      return null;
    }
  };
  const read = () => {
    const records = readable();
    if (records) return records;
    throw Object.assign(
      new Error(
        "This desktop can no longer decrypt its saved pairing. Enter a new code from the Host.",
      ),
      { fatal: true, refusal: "unauthorized" },
    );
  };
  const write = (records) => {
    available();
    mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${process.pid}.tmp`;
    writeFileSync(
      temporary,
      safeStorage.encryptString(JSON.stringify(records)),
      { mode: 0o600 },
    );
    renameSync(temporary, file);
  };
  return {
    /** Throws when a new pairing could not be saved. */
    check: () => {
      readable();
    },
    matching(origin) {
      const entries = Object.entries(readable() ?? {}).filter(
        ([, record]) => record.origin === origin,
      );
      if (!entries.length) return null;
      const [credentialId, { hostId, fingerprint }] = entries.at(-1);
      if (
        !hostId ||
        !fingerprint ||
        entries.some(
          ([, record]) =>
            record.hostId !== hostId || record.fingerprint !== fingerprint,
        )
      )
        return null;
      return { identity: { hostId, fingerprint }, credentialId };
    },
    put(record) {
      let records = readable();
      if (!records) {
        // Set aside rather than lost, in case its key comes back.
        renameSync(file, `${file}.unreadable`);
        records = {};
      }
      const id = randomUUID();
      for (const [key, prior] of Object.entries(records)) {
        // A replacement is paired only after the user confirms the new
        // signed identity. Keep one unambiguous grant per HTTPS origin.
        if (prior.origin === record.origin) delete records[key];
      }
      records[id] = record;
      write(records);
      return id;
    },
    get(id) {
      const record = read()[id];
      if (!record)
        throw Object.assign(
          new Error(
            "The saved pairing is missing. Enter a new code from the Host.",
          ),
          { fatal: true, refusal: "unauthorized" },
        );
      return record;
    },
    removeOrigin(origin) {
      const records = readable();
      if (!records) return;
      let changed = false;
      for (const [id, record] of Object.entries(records)) {
        if (record.origin !== origin) continue;
        delete records[id];
        changed = true;
      }
      if (changed) write(records);
    },
    remove(id) {
      const records = read();
      delete records[id];
      write(records);
    },
  };
}
