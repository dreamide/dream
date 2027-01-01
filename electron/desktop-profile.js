// One preference per desktop profile. No session token or list of old origins.
import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { httpsOrigin } from "@dream/host";

export const workspaceKey = (identity) => {
  const { hostId, fingerprint } = identity ?? {};
  if (
    ![hostId, fingerprint].every(
      (value) =>
        typeof value === "string" && value.trim() && value === value.trim(),
    )
  )
    throw new Error("The Host identity is incomplete.");
  return createHash("sha256")
    .update(JSON.stringify([hostId, fingerprint]))
    .digest("hex");
};

export function desktopProfile(localPath) {
  const file = `${localPath}.desktop.json`;
  const read = () =>
    existsSync(file)
      ? JSON.parse(readFileSync(file, "utf8"))
      : { kind: "local" };
  const write = (value) => {
    const temp = `${file}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(value), { mode: 0o600, flush: true });
    renameSync(temp, file);
  };
  const choice = (value) => {
    if (value?.kind === "local") return { kind: "local" };
    if (value?.kind !== "external")
      throw new Error("Unknown desktop Host preference.");
    const origin = httpsOrigin(value.origin);
    if (!value.identity && !value.credentialId)
      return { kind: "external", origin };
    workspaceKey(value.identity);
    const { hostId, fingerprint } = value.identity;
    if (typeof value.credentialId !== "string" || !value.credentialId.trim())
      throw new Error("Missing device credential reference.");
    return {
      kind: "external",
      origin,
      identity: { hostId, fingerprint },
      credentialId: value.credentialId,
    };
  };
  return {
    localPath,
    credentialsFile: `${localPath}.device-credentials`,
    read: () => choice(read()),
    theme: () => read().theme,
    saveTheme(theme) {
      write({ ...read(), theme });
    },
    save(value) {
      const { installId, theme } = read();
      write({ installId, theme, ...choice(value) });
    },
    readInstallation: () => read().installId,
    installId(legacy) {
      const current = read();
      if (current.installId) return current.installId;
      const installId = legacy ?? randomUUID();
      write({ ...choice(current), theme: current.theme, installId });
      return installId;
    },
    workspacePath(identity) {
      return identity ? `${localPath}.${workspaceKey(identity)}.db` : localPath;
    },
  };
}
