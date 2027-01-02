// Settings reads as one list. It names the Host only once there is another to
// tell it from, and turns off what a device without manage access cannot save.
import { flushSync } from "react-dom";
import { HostPickerContext } from "@/components/ide/connection/host-picker-context";
import { useIdeStore } from "@/components/ide/ide-store";
import { SettingsWorkspace } from "@/components/ide/settings-workspace";
import { setHostAccess } from "@/components/ide/store/host-access";
import {
  forgetHostCapabilities,
  rememberHostCapabilities,
} from "@/components/ide/store/host-capabilities";
import { Dialog } from "@/components/ui/dialog";
import messages from "@/i18n/messages/en.json";
import { apiClient } from "@/lib/api-client";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { terminalClient } from "@/lib/terminal-client";

const studio = { name: "studio", origin: "https://studio.example.com" };
const pages = ["general", "chat", "providers", "skills", "mcp", "archived"];
const settingsText = messages.settings;
const skill = {
  name: "notes",
  scope: "user",
  provider: "anthropic",
  path: "/notes",
  source: "fixture",
  enabled: true,
  kind: "skill",
  description: "Takes notes",
};
const server = {
  id: "docs",
  name: "docs",
  transport: "stdio",
  command: "docs",
  args: [],
  url: "",
  enabled: true,
  env: {},
  headers: {},
  envKeys: [],
  headerKeys: [],
  secretsMissing: false,
  createdAt: "2026-01-01T00:00:00.000Z",
};
const linked = { enabled: false, pending: [], conflicts: [], errors: [] };
const onStudio = settingsText.onHost.replace("{host}", studio.name);

export async function checkSettingsHost({ check, render, waitFor }) {
  const {
    cliLatestVersions,
    homeCatalog,
    providerModels,
    refreshProviderModels,
    savedPrompts,
    settings,
    settingsSection,
  } = useIdeStore.getState();
  const home = connectionSupervisor.get();
  const { detectShells } = terminalClient;
  const { claudeSkillLinks, hostSettings, hostStatus, readSkill, skills } =
    apiClient;
  const bridge = Object.getOwnPropertyDescriptor(window, "dream");
  const text = () => document.querySelector("[role=dialog]").innerText;
  const count = (part) => text().split(part).length - 1;
  const open = (section) =>
    flushSync(() => useIdeStore.setState({ settingsSection: section }));
  const mount = (hosts, externalOrigin) => {
    render(null);
    Object.defineProperty(window, "dream", {
      configurable: true,
      value: {
        isElectron: true,
        hostMode: "detached",
        externalOrigin,
        getUpdateStatus: async () => ({ state: "idle" }),
        onUpdateStatus: () => () => {},
      },
    });
    render(
      <HostPickerContext value={{ hosts, connect() {} }}>
        <Dialog open>
          <SettingsWorkspace />
        </Dialog>
      </HostPickerContext>,
    );
  };
  try {
    connectionSupervisor.set("ready");
    rememberHostCapabilities(["host-settings", "host-controls"]);
    terminalClient.detectShells = async () => [
      { id: "bash", label: "bash", shellPath: "/bin/bash" },
    ];
    apiClient.hostSettings = async () => ({
      initialized: true,
      settings: {},
      mcpServers: [server],
    });
    apiClient.skills = async () => ({ skills: [skill], errors: [] });
    apiClient.readSkill = async () => ({ body: "" });
    apiClient.claudeSkillLinks = async () => linked;
    useIdeStore.setState({
      cliLatestVersions: { openai: "2.0.0" },
      homeCatalog: { loaded: true, error: null },
      providerModels: {
        ...providerModels,
        openai: {
          ...providerModels.openai,
          installed: true,
          version: "1.0.0",
          models: [{ id: "first", label: "First" }],
        },
      },
      savedPrompts: [{ id: "tidy", name: "Tidy", prompt: "Tidy this up" }],
      settings: {
        ...settings,
        disabledProviders: [],
        openAiSelectedModels: ["first"],
      },
      refreshProviderModels: async () => {},
      settingsSection: "general",
    });

    mount([]);
    for (const page of pages) {
      open(page);
      if (page === "mcp")
        await waitFor(
          () => text().includes(server.command),
          "MCP servers never loaded",
        );
      check(
        !/\bhosts?\b/i.test(text()) &&
          !text().includes(settingsText.onThisComputer),
        `Settings > ${page} should not mention a Host on a single computer`,
      );
    }

    mount([{ ...studio, enabled: false }]);
    open("chat");
    check(
      !text().includes(settingsText.onThisComputer),
      "A disabled Host should not bring back the Host labels",
    );

    mount([studio]);
    open("chat");
    check(
      count(settingsText.onThisComputer) === 1,
      "With a second Host, this computer's settings should say so once",
    );

    const button = (label) =>
      Array.from(document.querySelectorAll("[role=dialog] button")).find(
        (item) => (item.ariaLabel || item.innerText.trim()) === label,
      );
    const switches = () =>
      Array.from(document.querySelectorAll('[role="switch"]'));
    const off = (item) => item.hasAttribute("data-disabled");
    const permission = () => document.getElementById("default-permission-mode");
    // The buttons that change the Host, and how many switches do.
    const editing = [
      [
        "providers",
        [
          messages.ui.cliUpdateAll,
          messages.ui.cliUpdateAvailable.replace("{version}", "2.0.0"),
        ],
        2,
      ],
      ["skills", [messages.skills.newSkill], 2],
      [
        "mcp",
        [
          settingsText.mcpImport,
          settingsText.mcpAddServer,
          messages.common.edit,
          messages.common.delete,
        ],
        1,
      ],
    ];
    const checkEditing = async (disabled, state) => {
      open("chat");
      await waitFor(
        () => permission() && permission().disabled === disabled,
        `Default permissions: wrong while ${state}`,
      );
      for (const [page, buttons, count] of editing) {
        open(page);
        await waitFor(
          () =>
            switches().length === count &&
            switches().every((item) => off(item) === disabled) &&
            buttons.every(
              (label) => button(label)?.matches(":disabled") === disabled,
            ),
          `Settings > ${page}: controls wrong while ${state}`,
        );
        check(
          text().includes(settingsText.hostReadOnly) ===
            (state === "read-only"),
          `Settings > ${page}: explanation wrong while ${state}`,
        );
      }
    };

    const checkSaveAsSkill = async (disabled) => {
      open("prompts");
      button(`${messages.common.more} · Tidy`).click();
      const item = () =>
        Array.from(document.querySelectorAll("[role=menuitem]")).find(
          (entry) => entry.innerText.trim() === messages.skills.saveAsSkill,
        );
      await waitFor(
        () => item() && off(item()) === disabled,
        `Saving a prompt as a skill should be ${disabled ? "off" : "on"}`,
      );
    };

    setHostAccess("unknown");
    const answer = Promise.withResolvers();
    apiClient.hostStatus = () => answer.promise;
    mount([studio], studio.origin);
    for (const page of pages) {
      open(page);
      if (page === "mcp")
        await waitFor(
          () => text().includes(server.command),
          "MCP servers never loaded",
        );
      check(
        count(onStudio) === 1,
        `Settings > ${page} should name the remote Host once`,
      );
    }
    await checkEditing(true, "checking");
    answer.resolve({ manager: true });
    await checkEditing(false, "managing");
    await checkSaveAsSkill(false);

    apiClient.hostStatus = async () => ({ manager: false });
    mount([studio], studio.origin);
    await checkEditing(true, "read-only");
    await checkSaveAsSkill(true);
    open("chat");
    check(
      count(settingsText.hostReadOnly) === 1 &&
        switches().filter((item) => !off(item)).length === 4,
      "Only the Host's own chat settings should be read-only",
    );
    open("general");
    await waitFor(
      () =>
        document.querySelector(`[aria-label="${settingsText.shellPath}"]`)
          ?.disabled === false,
      "The shell is this desktop's choice and should stay editable",
    );

    setHostAccess("unknown");
    apiClient.hostStatus = async () => {
      throw new Error("offline");
    };
    mount([studio], studio.origin);
    await checkEditing(false, "unanswered");
    flushSync(() => setHostAccess("view"));
    await checkEditing(true, "read-only");

    flushSync(() => connectionSupervisor.set("offline"));
    open("chat");
    check(
      !permission() && text().includes(settingsText.groupToolCalls),
      "An away Host should take only its own group from the page",
    );
  } finally {
    render(null);
    if (bridge) Object.defineProperty(window, "dream", bridge);
    else Reflect.deleteProperty(window, "dream");
    Object.assign(apiClient, {
      claudeSkillLinks,
      hostSettings,
      hostStatus,
      readSkill,
      skills,
    });
    setHostAccess("unknown");
    terminalClient.detectShells = detectShells;
    forgetHostCapabilities();
    connectionSupervisor.set(home.status, home.error);
    useIdeStore.setState({
      cliLatestVersions,
      homeCatalog,
      providerModels,
      refreshProviderModels,
      savedPrompts,
      settings,
      settingsSection,
    });
  }
}
