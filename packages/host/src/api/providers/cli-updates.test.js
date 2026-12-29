import { describe, expect, it, vi } from "vitest";
import {
  CLI_UPDATE_PROVIDERS,
  parseAntigravityLatestVersion,
  parseGrokChannel,
  summarizeUpgradeOutput,
  upgradeCli,
} from "./cli-updates.js";

describe("parseAntigravityLatestVersion", () => {
  it("extracts version from tag_name", () => {
    expect(parseAntigravityLatestVersion({ tag_name: "v1.4.5" })).toBe("1.4.5");
    expect(parseAntigravityLatestVersion({ tag_name: "1.4.6" })).toBe("1.4.6");
    expect(
      parseAntigravityLatestVersion({ tag_name: "v1.5.0-preview.1" }),
    ).toBe("1.5.0-preview.1");
  });

  it("extracts version from name when tag_name is missing", () => {
    expect(parseAntigravityLatestVersion({ name: "Release 1.4.5" })).toBe(
      "1.4.5",
    );
  });

  it("returns null for invalid inputs", () => {
    expect(parseAntigravityLatestVersion(null)).toBeNull();
    expect(parseAntigravityLatestVersion({})).toBeNull();
    expect(
      parseAntigravityLatestVersion({ tag_name: "not-a-version" }),
    ).toBeNull();
  });
});

describe("parseGrokChannel", () => {
  it("uses the channel printed by grok --version", () => {
    expect(parseGrokChannel("grok 1.0.41 (4220f3b224a6) [stable]")).toBe(
      "stable",
    );
    expect(parseGrokChannel("grok 1.0.42 (abc) [alpha]")).toBe("alpha");
  });

  it("falls back to stable for unknown or missing channels", () => {
    expect(parseGrokChannel("grok 1.0.41")).toBe("stable");
    expect(parseGrokChannel("grok 1.0.41 [nightly]")).toBe("stable");
    expect(parseGrokChannel(null)).toBe("stable");
  });
});

describe("summarizeUpgradeOutput", () => {
  it("strips colors and progress redraws", () => {
    expect(
      summarizeUpgradeOutput(
        "\u001b[32mDownloading\u001b[0m 50%\r100%\n",
        "\nUpdated to 2.1.283\n",
      ),
    ).toBe("Downloading 50%\n100%\nUpdated to 2.1.283");
  });

  it("keeps only the tail of long output", () => {
    const lines = Array.from({ length: 30 }, (_, index) => `line ${index}`);
    const summary = summarizeUpgradeOutput(lines.join("\n"), undefined);
    expect(summary.split("\n")).toEqual(lines.slice(-12));
  });
});

const run = vi.hoisted(() =>
  vi.fn(async () => ({ stdout: "updated", stderr: "" })),
);
vi.mock("../shared/cli.js", () => ({
  execCliCommand: run,
  cliCatalog: { forget: vi.fn() },
}));
vi.mock("./antigravity-cli.js", () => ({
  execAntigravityCliCommand: (...args) => run("agy", ...args),
}));

it.each(
  CLI_UPDATE_PROVIDERS,
)("runs the installed %s updater once for concurrent requests", async (provider) => {
  run.mockClear();
  const expected = {
    anthropic: ["claude", "update"],
    openai: ["codex", "update"],
    opencode: ["opencode", "upgrade"],
    grok: ["grok", "update"],
    antigravity: ["agy", "update"],
  };
  const [command, action] = expected[provider];
  const first = upgradeCli(provider);
  expect(upgradeCli(provider)).toBe(first);
  expect(await first).toEqual({ ok: true, output: "updated" });
  expect(run).toHaveBeenCalledExactlyOnceWith(
    command,
    [action],
    expect.objectContaining({ closeStdin: true }),
  );
});
