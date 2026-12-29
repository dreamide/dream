import { execCliCommand, getCliVersion } from "../shared/cli.js";

// Version lookup has already populated the host's CLI PATH. On Windows
// opencode may be a .cmd shim.
export const openCodeLaunch = {
  command: "opencode",
  shell: process.platform === "win32",
};

const readApiCatalog = async (resource, projectPath) => {
  const { stdout } = await execCliCommand(
    "opencode",
    [
      "api",
      "GET",
      `/api/${resource}`,
      ...(projectPath
        ? ["-H", `x-opencode-directory:${encodeURIComponent(projectPath)}`]
        : []),
    ],
    { maxBuffer: 20 * 1024 * 1024, timeout: 20_000 },
  );
  const { data } = JSON.parse(stdout);
  if (!Array.isArray(data)) {
    throw new Error(`OpenCode did not list its ${resource}s.`);
  }
  return data;
};

// Older CLIs may prefix the array with diagnostic text.
export const parseDebugSkills = (text) => {
  const start = text.indexOf("[");
  if (start < 0) {
    return [];
  }
  let parsed;
  try {
    parsed = JSON.parse(text.slice(start));
  } catch {
    return [];
  }
  return parsed;
};

const sdkCli = Object.freeze({
  chat: "sdk",
  prompt: "sdk",
  models: (force) => (force ? ["models", "--refresh"] : ["models"]),
  async commands(projectPath, withServer) {
    const list = async (client) => {
      const result = await client.command.list(
        projectPath ? { query: { directory: projectPath } } : undefined,
      );
      if (result.error) {
        throw new Error("OpenCode did not list its commands.");
      }
      return Array.isArray(result.data) ? result.data : [];
    };
    return withServer({}, list);
  },
  async skills(projectPath) {
    const { stdout } = await execCliCommand("opencode", ["debug", "skill"], {
      ...(projectPath ? { cwd: projectPath } : {}),
      maxBuffer: 20 * 1024 * 1024,
      timeout: 20_000,
    });
    return parseDebugSkills(String(stdout ?? ""));
  },
  stats: ({ days, limit, project }) => ({
    trySdk: true,
    format: "text",
    args: [
      "stats",
      "--days",
      String(days),
      "--models",
      String(limit),
      ...(project ? ["--project", ""] : []),
    ],
  }),
});

const standaloneCli = Object.freeze({
  chat: "acp",
  prompt: "standalone",
  models: () => ["models"],
  commands: (projectPath) => readApiCatalog("command", projectPath),
  skills: (projectPath) => readApiCatalog("skill", projectPath),
  stats: ({ days, limit, project }) => ({
    trySdk: false,
    format: "json",
    args: [
      "stats",
      "--days",
      String(days),
      "--models",
      "--json",
      "--limit",
      String(limit),
      ...(project ? ["--project", "."] : []),
    ],
  }),
});

/** 1.x prints a bare version. From 2.x the CLI reports "opencode v2.x.y"
 * and no longer serves the HTTP API expected by the SDK. Unknown versions
 * retain the original SDK behavior. Model discovery already has the version. */
export const openCodeCliFor = (version) =>
  Number(version?.match(/(\d+)\./)?.[1]) >= 2 ? standaloneCli : sdkCli;
export const openCodeCli = async () =>
  openCodeCliFor(await getCliVersion("opencode"));
