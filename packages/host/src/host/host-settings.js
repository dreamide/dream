// The Host settings service: the run defaults and MCP servers a Host keeps
// for every client (@dream/protocol/host-settings.js), read and written by its
// clients and read by its runs (api/chat/run-config.js).
//
// Definitions are in the state database (host-settings-store.js) and their
// secret values in the secrets file (host-secrets.js). A secret is written
// before the definition that names it, and dropped after the definition
// is; a definition whose secret is missing reads as "not set"
// (`secretsMissing`), and runs go without that server. Writes run one at a
// time; each is announced on the catalog channel as a `hostSettings` event
// that carries nothing but its origin, so every client reads the settings
// again with what its own access allows.

import { randomUUID } from "node:crypto";

const pick = (values, keys) =>
  Object.fromEntries(
    keys
      .filter((key) => Object.hasOwn(values, key))
      .map((key) => [key, values[key]]),
  );

/**
 * @param {{
 *   bus: ReturnType<typeof import("./state-bus.js").createHostStateBus>,
 *   secrets: ReturnType<typeof import("./host-secrets.js").createHostSecrets>,
 * }} options
 */
export function createHostSettings({ bus, secrets }) {
  if (!bus) throw new Error("createHostSettings requires a Host state bus.");
  // A restart also invalidates outstanding edits. Every list write,
  // including a legacy replacement or an import, retires the old revision.
  let mcpRevision = randomUUID();
  const readStored = () => bus.read("host-settings");
  const writeStored = async (change, { origin = null } = {}) => {
    const result = await bus.write("host-settings", change);
    if (result.written) {
      if (change.mcpServers) mcpRevision = randomUUID();
      bus.publish({ kind: "hostSettings", origin });
    }
    return result;
  };
  let chain = Promise.resolve();
  const serial = (task) => {
    const run = chain.then(task, task);
    chain = run.catch(() => {});
    return run;
  };

  /** A definition with its secret values, and whether any is missing. */
  const withSecrets = (definition) => {
    const stored = secrets.mcpServer(definition.id) ?? { env: {}, headers: {} };
    const env = pick(stored.env, definition.envKeys);
    const headers = pick(stored.headers, definition.headerKeys);
    return {
      ...definition,
      env,
      headers,
      secretsMissing:
        Object.keys(env).length < definition.envKeys.length ||
        Object.keys(headers).length < definition.headerKeys.length,
    };
  };

  const snapshot = (stored, shown) => ({
    ...stored,
    mcpRevision,
    mcpServers: stored.mcpServers.map((definition) => {
      const server = withSecrets(definition);
      return shown ? server : { ...server, env: {}, headers: {} };
    }),
  });

  const write = async (
    change,
    { importOnce = false, origin = null, readBack = undefined } = {},
  ) => {
    if (importOnce && (await readStored()).initialized)
      return { written: false };
    const servers = Array.isArray(change.mcpServers) ? change.mcpServers : null;
    if (
      servers &&
      change.expectedMcpRevision !== undefined &&
      change.expectedMcpRevision !== mcpRevision
    ) {
      throw Object.assign(new Error("MCP servers changed. Review and retry."), {
        httpStatus: 409,
      });
    }
    // The secrets as they were, should the definitions not be written.
    const before = servers ? secrets.snapshot() : null;
    if (servers) secrets.setMcpServers(servers);
    let result;
    try {
      result = await writeStored(
        {
          importOnce,
          inherit: change.inherit,
          // Definitions only: the values stay in this process.
          mcpServers: servers?.map(({ env, headers, ...server }) => ({
            ...server,
            envKeys: Object.keys(env ?? {}),
            headerKeys: Object.keys(headers ?? {}),
          })),
          settings: change.settings,
        },
        { origin },
      );
    } catch (error) {
      if (before) secrets.restore(before);
      throw error;
    }
    const stored = await readStored();
    secrets.keepMcpServers(stored.mcpServers.map((server) => server.id));
    return readBack === undefined ? result : snapshot(stored, readBack.secrets);
  };

  return {
    /**
     * The Host settings and MCP servers. Secret values only with
     * `secrets` (a `manage` caller); otherwise each server's `env` and
     * `headers` are empty, and `envKeys`, `headerKeys` and
     * `secretsMissing` say what it has.
     * @param {{ secrets?: boolean }} [options]
     */
    read: ({ secrets: shown = false } = {}) =>
      serial(async () => snapshot(await readStored(), shown)),

    // Keep the result paired with its revision, even if another writer
    // has already queued a replacement.
    updateAndRead: (change, { origin = null, secrets = false } = {}) =>
      serial(() => write(change, { origin, readBack: { secrets } })),

    /**
     * Sets the `settings` named (others are kept) and, when `mcpServers`
     * is a list, the Host's MCP servers, secrets included.
     * @param {{ settings?: object, inherit?: string[], mcpServers?: any[], expectedMcpRevision?: string }} change
     * @param {{ origin?: string | null }} [options]
     */
    update: (change, options) => serial(() => write(change, options)),

    /**
     * The same, once: only on a Host that has never been given settings.
     * `imported` says whether it was this time.
     * @param {{ settings?: object, mcpServers?: any[] }} change
     * @param {{ origin?: string | null }} [options]
     */
    importOnce: (change, options) =>
      serial(async () => ({
        imported: (await write(change, { ...options, importOnce: true }))
          .written,
      })),

    /**
     * What a run reads: every setting, and the enabled MCP servers whose
     * secrets are all there, as a run request carries them.
     */
    forRun: () =>
      serial(async () => {
        const { mcpServers, settings } = await readStored();
        return {
          mcpServers: mcpServers
            .filter((definition) => definition.enabled !== false)
            .map(withSecrets)
            .filter((server) => !server.secretsMissing)
            .map(
              ({
                envKeys,
                headerKeys,
                secretsMissing,
                createdAt,
                ...server
              }) => ({
                ...server,
                ...(createdAt ? { createdAt } : {}),
              }),
            ),
          settings,
        };
      }),
  };
}
