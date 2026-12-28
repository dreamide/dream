import { execCliCommand, getCliVersion } from "../shared/cli.js";

// 1.x prints a bare version. 2.x prints "opencode v2.x.y" and no longer
// serves the HTTP API or startup banner expected by the 1.x SDK.
export const isOpenCodeV2 = (version) =>
  Number(version?.match(/(\d+)\./)?.[1]) >= 2;

export const usesOpenCodeV2 = async () =>
  isOpenCodeV2(await getCliVersion("opencode"));

// Version lookup has already populated the host's CLI PATH. On Windows
// opencode may be a .cmd shim.
export const openCodeLaunch = {
  command: "opencode",
  shell: process.platform === "win32",
};

export const readOpenCodeV2Catalog = async (resource, projectPath) => {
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
