// The profile stores credential references. Only the encrypted store has tokens.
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
  // Older profiles stored the selected External directly at the top level.
  const catalog = (data = read()) => {
    const entries = data.hosts ?? (data.kind === "external" ? [data] : []);
    return entries.map((entry) => ({
      ...choice(entry),
      enabled: entry.enabled !== false,
      name:
        typeof entry.name === "string" ? entry.name.trim().slice(0, 80) : "",
    }));
  };
  const persist = ({ installId, theme, application }, selected, hosts) => {
    write({
      installId,
      theme,
      application,
      kind: selected.kind,
      origin:
        selected.kind === "external" ? httpsOrigin(selected.origin) : undefined,
      hosts,
    });
  };
  const saved = (hosts, origin) => {
    const host = hosts.find((entry) => entry.origin === origin);
    if (!host) throw new Error("This Host is no longer saved.");
    return host;
  };
  return {
    localPath,
    credentialsFile: `${localPath}.device-credentials`,
    read() {
      const data = read();
      return data.kind === "external"
        ? saved(catalog(data), httpsOrigin(data.origin))
        : choice(data);
    },
    hosts: catalog,
    application: () => read().application,
    saveApplication(application) {
      write({ ...read(), application });
    },
    theme: () => read().theme,
    saveTheme(theme) {
      write({ ...read(), theme });
    },
    save(value, { name, editing } = {}) {
      const data = read();
      const hosts = catalog(data);
      const selected = choice(value);
      if (selected.kind === "external") {
        const prior = hosts.find(
          (host) => host.origin === (editing ?? selected.origin),
        );
        const entry = {
          ...selected,
          enabled: prior?.enabled ?? true,
          name: name?.trim().slice(0, 80) ?? prior?.name ?? "",
        };
        if (prior) hosts[hosts.indexOf(prior)] = entry;
        else hosts.push(entry);
      }
      persist(data, selected, hosts);
    },
    setEnabled(origin, enabled) {
      if (typeof enabled !== "boolean")
        throw new Error("Invalid Host visibility.");
      const data = read();
      const hosts = catalog(data);
      saved(hosts, origin).enabled = enabled;
      persist(data, data, hosts);
    },
    rename(origin, name) {
      const data = read();
      const hosts = catalog(data);
      saved(hosts, origin).name = name.trim().slice(0, 80);
      persist(data, data, hosts);
    },
    forget(origin) {
      const data = read();
      const hosts = catalog(data);
      const entry = saved(hosts, origin);
      persist(
        data,
        data.kind === "external" && httpsOrigin(data.origin) === origin
          ? { kind: "local" }
          : data,
        hosts.filter((host) => host !== entry),
      );
    },
    readInstallation: () => read().installId,
    installId(legacy) {
      const current = read();
      if (current.installId) return current.installId;
      const installId = legacy ?? randomUUID();
      write({ ...current, installId });
      return installId;
    },
    workspacePath(identity) {
      return identity ? `${localPath}.${workspaceKey(identity)}.db` : localPath;
    },
  };
}
