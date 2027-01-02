import { NextIntlClientProvider } from "next-intl";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { toast } from "sonner";
import { ReadFileChip } from "@/components/ide/assistant-message/chips/read-file-chip";
import { BrowserPanel } from "@/components/ide/browser-panel";
import {
  buildProjectReferenceIndex,
  MENTION_ICON_SLOT,
} from "@/components/ide/chat/composer-draft";
import { MarkdownFileLink } from "@/components/ide/chat/markdown-file-link";
import { UserMessageContent } from "@/components/ide/chat/message-content";
import { invalidateProviderCatalogs } from "@/components/ide/chat/provider-catalog";
import { GitFooterActions } from "@/components/ide/git-panel/footer-actions";
import { ProjectTabs } from "@/components/ide/header/project-tabs";
import { hostCatalogBaselines, useIdeStore } from "@/components/ide/ide-store";
import { SettingsWorkspace } from "@/components/ide/settings-workspace";
import { SkillsSettingsSection } from "@/components/ide/skills/skills-settings-section";
import { StashPanel } from "@/components/ide/stash-panel";
import { ChatFileProject } from "@/components/ide/use-open-project-file";
import { WorkspaceNavRail } from "@/components/ide/workspace/side-nav";
import { UsageDialog } from "@/components/ide/workspace/usage-button";
import { CodeWorkspace } from "@/components/ide/workspaces/code-workspace";
import { Dialog } from "@/components/ui/dialog";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { ALL_PROVIDERS, createProjectConfig } from "@/lib/ide-defaults";
import { terminalClient } from "@/lib/terminal-client";
import "@/app/globals.css";
import { WriteFileChip } from "@/components/ide/assistant-message/chips/write-file-chip";
import { WorktreeComparison } from "@/components/ide/git-actions/worktree-comparison";
import messages from "@/i18n/messages/en.json";
import { apiClient } from "@/lib/api-client";
import { checkBots } from "./bots";
import { checkImagine } from "./imagine";
import { checkSchedules } from "./schedules";
import { checkSettingsConnections } from "./settings-connections";
import { checkSettingsHost } from "./settings-host";

const root = createRoot(document.getElementById("root"));
const render = (child) =>
  flushSync(() =>
    root.render(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={messages}>
        {child}
      </NextIntlClientProvider>,
    ),
  );

function check(ok, message) {
  if (!ok)
    throw new Error(`${document.documentElement.className} — ${message}`);
}

async function waitFor(predicate, message) {
  const deadline = performance.now() + 5000;
  while (!predicate()) {
    check(performance.now() < deadline, message);
    await new Promise((resolve) => setTimeout(resolve, 16));
  }
}

async function checkComparison() {
  const requests = [];
  apiClient.gitWorktreeCompareDiff = (_query, { signal }) => {
    const pending = Promise.withResolvers();
    requests.push({ ...pending, signal });
    return pending.promise;
  };
  const compare = {
    aheadCount: 1,
    behindCount: 0,
    baseBranch: "main",
    mainBranch: "main",
    mainClean: true,
    baseExistsLocally: true,
    commits: [],
    files: [
      { path: "demo.ts", addedLines: 1, removedLines: 0, status: "modified" },
    ],
  };
  render(
    <WorktreeComparison
      compare={compare}
      projectPath="/fixture"
      baseRef="main"
    />,
  );
  const button = document.querySelector("button[aria-expanded]");
  const toggle = () => flushSync(() => button.click());
  toggle();
  await waitFor(() => requests.length === 1, "Diff never requested");
  toggle();
  check(
    requests[0].signal.aborted,
    "Closing a pending diff should abort its request",
  );
  toggle();
  await waitFor(
    () => requests.length === 2,
    "Reopening should start a fresh request",
  );
  requests[1].reject(new Error("Fixture read failed"));
  await waitFor(
    () => document.body.innerText.includes("Fixture read failed"),
    "Missing load error",
  );
  toggle();
  toggle();
  await waitFor(() => requests.length === 3, "Reopening an error should retry");
  requests[2].resolve({ diff: "fresh response" });
  await waitFor(
    () => document.body.innerText.includes("fresh response"),
    "Missing delayed diff",
  );
  requests[0].resolve({ diff: "stale response" });
  await new Promise((resolve) => setTimeout(resolve, 32));
  check(
    document.body.innerText.includes("fresh response") &&
      !document.body.innerText.includes("stale response"),
    "Cancelled request overwrote the new diff",
  );
  toggle();
  toggle();
  await new Promise((resolve) => setTimeout(resolve, 32));
  check(
    requests.length === 3 && document.body.innerText.includes("fresh response"),
    "Successful diff should stay cached",
  );
}

const write = { type: "tool-writeFile", input: { filePath: "foo.ts" } };

function checkApproval() {
  const part = {
    ...write,
    state: "approval-requested",
    approval: { id: "sample" },
  };
  const action = (label) =>
    Array.from(document.querySelectorAll("button")).find(
      (b) => b.innerText === label,
    );
  render(<WriteFileChip part={part} />);
  check(
    !action(messages.assistant.reject),
    "Missing approval handler should hide controls",
  );
  const answers = [];
  render(
    <WriteFileChip
      part={part}
      onToolApproval={(answer) => answers.push(answer)}
    />,
  );
  action(messages.assistant.reject)?.click();
  check(
    answers.length === 1 &&
      answers[0].id === "sample" &&
      answers[0].approved === false,
    "Wrong rejection",
  );
  action(messages.assistant.approve)?.click();
  check(
    answers.length === 2 &&
      answers[1].id === "sample" &&
      answers[1].approved &&
      answers[1].scope === "once",
    "Approval should authorize only this call",
  );
}

const patch =
  "diff --git a/foo.ts b/foo.ts\n--- a/foo.ts\n+++ b/foo.ts\n@@ -1 +1 @@\n-old\n+new\n";
const added =
  "diff --git a/foo.ts b/foo.ts\nnew file mode 100644\n--- /dev/null\n+++ b/foo.ts\n@@ -0,0 +1 @@\n+new\n";

async function checkCopies() {
  let copied;
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: {
      async writeText(text) {
        copied = text;
      },
    },
  });
  for (const [name, output, expected] of [
    ["content", { content: "abc" }, "abc"],
    ["raw patch", { diff: "raw patch" }, "raw patch"],
    ["parsed patch", { diff: patch }, patch],
    ["new file", { diff: added }, "new\n"],
  ]) {
    copied = null;
    render(
      <WriteFileChip
        key={name}
        defaultExpanded
        part={{ ...write, state: "output-available", output }}
      />,
    );
    document.querySelector("svg.lucide-copy")?.closest("button")?.click();
    await waitFor(() => copied !== null, `No copy from ${name}`);
    check(
      copied === expected,
      `Wrong copy from ${name}: ${JSON.stringify(copied)}`,
    );
  }
}

async function checkChatSkillMentions() {
  const name = "software-design-philosophy";
  render(
    <UserMessageContent
      message={{
        role: "user",
        metadata: { skillMentions: [name] },
        parts: [
          {
            type: "text",
            text: `review codebase with $${name}\n\nKeep \`$${name}\` and $unknown literal.`,
          },
        ],
      }}
      projectPath="/fixture"
    />,
  );
  await waitFor(() => document.querySelector("#root p"), "Missing user text");
  const badges = document.querySelectorAll('#root [data-slot="badge"]');
  check(
    badges.length === 1 &&
      badges[0].textContent === name &&
      badges[0].closest("p")?.textContent === `review codebase with ${name}`,
    "A skill at the end of a sentence should render as one inline badge",
  );
  const style = getComputedStyle(badges[0]);
  check(
    style.display === "inline-flex" &&
      style.backgroundColor !== "rgba(0, 0, 0, 0)",
    "The inline skill badge should have a visible background",
  );
  check(
    document.querySelector("#root code")?.textContent === `$${name}` &&
      document.querySelector("#root").textContent.includes("$unknown"),
    "Code and unknown mentions should stay literal",
  );
}

async function checkChatFiles(theme) {
  const { gitStatus, gitDiff } = apiClient;
  const external = [];
  const {
    activeProjectId,
    projects,
    openProjectFile,
    openExternalPath,
    settings,
  } = useIdeStore.getState();
  const projectPath = `/fixture/${theme}/shared`;
  const home = createProjectConfig(projectPath, settings);
  const remote = createProjectConfig(`${projectPath}/other`, settings);
  const origin = theme === "light" ? home : remote;
  const other = origin === home ? remote : home;
  const fileProject = { projectId: origin.id, projectPath: origin.path };
  const status = Promise.withResolvers();
  let calls = 0;
  const opened = [];
  apiClient.gitStatus = () => {
    calls++;
    return status.promise;
  };
  apiClient.gitDiff = async (query) => {
    calls++;
    check(query.previousPath === "old.ts", "Lost rename metadata");
    return { filePath: query.filePath, diff: "fixture patch" };
  };
  try {
    useIdeStore.setState({
      projects: [home, remote],
      activeProjectId: origin.id,
      openProjectFile: (id, path) => opened.push([id, path]),
      openExternalPath: (path) => external.push(path),
    });
    render(
      <ChatFileProject.Provider value={fileProject}>
        <WriteFileChip
          defaultExpanded
          part={{ ...write, state: "output-available", output: {} }}
        />
        <ReadFileChip
          defaultExpanded
          part={{
            type: "tool-readFile",
            state: "output-available",
            input: { filePath: "read.ts" },
            output: { content: "hello" },
          }}
        />
        <MarkdownFileLink projectPath={projectPath} href="/outside.txt">
          outside
        </MarkdownFileLink>
        <MarkdownFileLink projectPath={projectPath} href="link.ts">
          link.ts
        </MarkdownFileLink>
      </ChatFileProject.Provider>,
    );
    await waitFor(() => calls === 1, "Missing status read");
    flushSync(() => useIdeStore.setState({ activeProjectId: other.id }));
    status.resolve({
      changes: [{ path: "foo.ts", previousPath: "old.ts", status: "renamed" }],
    });
    await waitFor(
      () => document.body.innerText.includes("fixture patch"),
      "Wrong Chat diff",
    );
    check(calls === 2, "Unexpected Git requests");
    for (const name of ["foo.ts", "read.ts"]) {
      document
        .querySelector(`button[aria-label="Open ${name} in Files"]`)
        ?.click();
    }
    document.querySelector('a[href="/outside.txt"]')?.click();
    check(external.join() === "/outside.txt", "External path followed focus");
    document.querySelector('a[href="link.ts"]')?.click();
    check(
      opened.map(([, path]) => path).join() === "foo.ts,read.ts,link.ts" &&
        opened.every(([id]) => id === origin.id),
      `Chat file opened in the wrong Project: ${JSON.stringify(opened)}`,
    );
  } finally {
    render(null);
    Object.assign(apiClient, { gitStatus, gitDiff });
    useIdeStore.setState({
      activeProjectId,
      projects,
      openProjectFile,
      openExternalPath,
    });
  }
}

async function checkRemountedComposer(theme) {
  const originalSkills = apiClient.skills;
  const original = useIdeStore.getState();
  const settings = {
    ...original.settings,
    anthropicSelectedModels: ["claude-test"],
  };
  const project = createProjectConfig(`/composer-${theme}`, settings);
  const item = {
    id: "pick",
    text: `Use ${MENTION_ICON_SLOT}PDF on ${MENTION_ICON_SLOT}app.ts`,
    provider: "anthropic",
    model: "claude-test",
    permissionMode: "ask",
    modelSpeed: "standard",
    references: buildProjectReferenceIndex(["src/app.ts"]).filter(
      (entry) => entry.kind === "file",
    ),
  };
  project.ui.stashItems = [item];
  const reads = [];
  const runs = [];
  apiClient.skills = () => {
    const read = Promise.withResolvers();
    reads.push(read);
    return read.promise;
  };
  try {
    useIdeStore.setState({
      settings,
      activeProjectId: project.id,
      projects: [project],
      executeStashItem: () => {
        runs.push(useIdeStore.getState().projects[0].ui.stashItems[0]);
        return "fixture";
      },
    });
    const mount = () =>
      render(<StashPanel project={project} onClosePanel={() => {}} />);
    mount();
    await waitFor(
      () => reads.length === 1,
      "No skill discovery for retained pick",
    );
    render(null);
    mount();
    const form = document.getElementById("stash-item-input-pick");
    const attached = new DataTransfer();
    attached.items.add(new File(["shot"], "shot.png", { type: "image/png" }));
    form.dispatchEvent(
      new DragEvent("drop", {
        bubbles: true,
        cancelable: true,
        dataTransfer: attached,
      }),
    );
    await waitFor(
      () => form.textContent.includes("shot.png"),
      "Stash did not show the attachment",
    );
    form.requestSubmit();
    form.requestSubmit();
    await new Promise((resolve) => setTimeout(resolve, 0));
    invalidateProviderCatalogs("anthropic");
    await waitFor(() => reads.length === 2, "No replacement catalog");
    reads[0].resolve({ skills: [], errors: [] });
    await new Promise((resolve) => setTimeout(resolve, 0));
    check(!runs.length, "Submitted a picked label before discovery finished");
    reads[1].resolve({
      skills: [
        {
          name: "pdf",
          displayName: "PDF",
          provider: "anthropic",
          enabled: true,
          kind: "skill",
          scope: "user",
          source: "claude",
        },
      ],
      errors: [],
    });
    await waitFor(() => runs.length, "Stash did not resume submission");
    check(
      runs.length === 1 &&
        runs[0].text === "Use $pdf on @src/app.ts" &&
        runs[0].references[0]?.path === "src/app.ts",
      "Stash lost or duplicated the pick",
    );
    check(
      runs[0].files?.length === 1 &&
        runs[0].files[0].filename === "shot.png" &&
        runs[0].files[0].url === `data:image/png;base64,${btoa("shot")}`,
      "Stash lost the attachment",
    );
  } finally {
    render(null);
    apiClient.skills = originalSkills;
    invalidateProviderCatalogs("anthropic");
    useIdeStore.setState(original, true);
  }
}

async function checkSkills(_theme) {
  const makeSkill = (name, scope) => ({
    name,
    scope,
    provider: "anthropic",
    path: `/${name}`,
    source: "fixture",
    enabled: true,
    kind: "skill",
    description: `Description ${name}`,
  });
  apiClient.skills = async () => ({
    skills: [makeSkill("First", "user"), makeSkill("Second", "system")],
    errors: [],
  });
  apiClient.claudeSkillLinks = async () => ({
    enabled: false,
    pending: [],
    conflicts: [],
    errors: [],
  });
  const first = Promise.withResolvers();
  let requested = false;
  apiClient.readSkill = async ({ path }) => {
    if (path === "/Second") return { body: "Current preview" };
    requested = true;
    return first.promise;
  };
  render(<SkillsSettingsSection />);
  await waitFor(() => requested, "First skill not requested");
  check(
    document.querySelector("li button[aria-current=true]")?.title === "/First",
    "Wrong initial skill",
  );
  const switches = document.querySelectorAll("li [role=switch]");
  check(
    switches.length === 1 &&
      switches[0].closest("li")?.querySelector('button[title="/First"]'),
    "Only user skill should have a toggle",
  );
  document.querySelector('li button[title="/Second"]').click();
  await waitFor(
    () => document.body.innerText.includes("Current preview"),
    "Missing second skill",
  );
  first.resolve({ body: "Stale preview" });
  await new Promise((resolve) => setTimeout(resolve, 32));
  check(
    document.body.innerText.includes("Current preview") &&
      !document.body.innerText.includes("Stale preview"),
    "Stale skill preview",
  );
}

async function checkPull(theme) {
  const project = {
    path: `/fixture/${theme}`,
    id: `footer-${theme}`,
    name: "Footer",
  };
  apiClient.gitStatus = async () => ({
    isRepo: true,
    remoteName: "origin",
    upstreamBranch: "origin/main",
    branch: "main",
    aheadCount: 0,
    behindCount: 2,
    fileCount: 0,
    changes: [],
  });
  const pulls = [];
  const { gitWriteByProject, pullProject } = useIdeStore.getState();
  const { error, success } = toast;
  let conflict;
  let confirmation;
  try {
    useIdeStore.setState({
      gitWriteByProject: { [project.id]: "fetch" },
      pullProject: async (id, { strategy }) => {
        pulls.push({ id, strategy });
        const upstreamBranch = "origin/main";
        const result =
          strategy === "merge"
            ? {
                upstreamBranch,
                status: "conflict",
                commitCount: 0,
                conflictingFiles: [
                  "one",
                  "two",
                  "three",
                  "four",
                  "five",
                  "six",
                ],
              }
            : { upstreamBranch, commitCount: 2, rebased: true };
        return { ok: true, result };
      },
    });
    toast.error = (_message, opts) => {
      conflict = opts?.description;
    };
    toast.success = (message) => {
      confirmation = message;
    };
    render(<GitFooterActions active project={project} />);
    const trigger = () =>
      document.querySelector(`button[aria-label="${messages.git.gitActions}"]`);
    await waitFor(trigger, "No Git menu");
    trigger().click();
    const pullButton = () =>
      Array.from(document.querySelectorAll("[role=menuitem]")).find((x) =>
        x.innerText.startsWith(messages.git.pull),
      );
    await waitFor(pullButton, "No pull command");
    check(
      pullButton().getAttribute("aria-disabled") === "true",
      "Pull enabled during fetch",
    );
    flushSync(() => useIdeStore.setState({ gitWriteByProject: {} }));
    await waitFor(
      () =>
        pullButton()?.getAttribute("aria-disabled") !== "true" && pullButton(),
      "Pull stayed disabled",
    );
    pullButton().click();
    await waitFor(() => conflict, "Missing pull conflict");
    render(conflict);
    check(
      document.body.innerText.includes("five") &&
        !document.body.innerText.includes("six"),
      "Wrong conflict file limit",
    );
    Array.from(document.querySelectorAll("button"))
      .find((x) => x.innerText === messages.git.pullRebase)
      ?.click();
    await waitFor(
      () => confirmation?.includes("origin/main"),
      "Missing rebase confirmation",
    );
    check(
      pulls.map((p) => p.strategy).join() === "merge,rebase" &&
        pulls.every((p) => p.id === project.id),
      "Wrong pull target or retry strategy",
    );
  } finally {
    render(null);
    toast.error = error;
    toast.success = success;
    useIdeStore.setState({ gitWriteByProject, pullProject });
  }
}

async function checkInspector() {
  const project = {
    id: "preview",
    ui: { openChatIds: [], activeChatId: null },
    path: "/fixture/preview",
    name: "Preview",
    standalone: null,
    browserUrl: "https://example.invalid/",
  };
  const tab = { id: "guest", url: project.browserUrl, title: "Preview" };
  const {
    browserTabsByProject,
    activeBrowserTabIdByProject,
    browserStatusByTab,
    projects,
  } = useIdeStore.getState();
  const picks = [];
  const captures = [];
  const element = (name) => ({
    name,
    selector: name,
    rect: { x: 1, y: 1, width: 5, height: 5 },
    viewport: { width: 100, height: 100 },
  });
  const original = window.dream;
  try {
    useIdeStore.setState({
      projects: [project],
      browserTabsByProject: { preview: [tab] },
      activeBrowserTabIdByProject: { preview: tab.id },
    });
    render(<BrowserPanel active project={project} onClosePanel={() => {}} />);
    const guest = document.querySelector("webview");
    const button = document.querySelector(
      `button[aria-label="${messages.browser.selectElement}"]`,
    );
    const toggle = () => flushSync(() => button.click());
    let cancellations = 0;
    guest.executeJavaScript = (_script, pick) => {
      if (!pick) {
        cancellations++;
        return Promise.resolve();
      }
      const request = Promise.withResolvers();
      picks.push(request);
      return request.promise;
    };
    guest.getWebContentsId = () => 1;
    guest.getZoomFactor = () => 1;
    window.dream = {
      isElectron: true,
      captureBrowserPage: () => {
        const capture = Promise.withResolvers();
        captures.push(capture);
        return capture.promise;
      },
    };
    toggle();
    flushSync(() =>
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    );
    toggle();
    picks[0].resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 32));
    check(
      button.getAttribute("aria-pressed") === "true",
      "Old picker stopped the new inspection",
    );
    picks[1].resolve(element("previous"));
    await waitFor(() => captures.length === 1, "Missing first capture");
    await waitFor(
      () => button.getAttribute("aria-pressed") === "false",
      "Picker stayed active",
    );
    toggle();
    picks[2].resolve(element("current"));
    await waitFor(() => captures.length === 2, "Missing current capture");
    captures[1].reject(new Error("No screenshot"));
    await waitFor(
      () => document.querySelector("code")?.textContent === "current",
      "Missing text fallback",
    );
    captures[0].resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 32));
    check(
      document.querySelector("code")?.textContent === "current",
      "Late capture changed the current selection",
    );
    const navigate = () =>
      flushSync(() => guest.dispatchEvent(new Event("did-start-loading")));
    navigate();
    check(!document.querySelector("code"), "Navigation kept previous feedback");
    toggle();
    picks[3].resolve(element("interrupted"));
    await waitFor(
      () => captures.length === 3,
      "Missing capture before navigation",
    );
    navigate();
    captures[2].resolve(null);
    await new Promise((resolve) => setTimeout(resolve, 32));
    check(
      !document.querySelector("code"),
      "Navigation accepted a pending screenshot",
    );
    toggle();
    navigate();
    picks[4].reject(new Error("Navigation"));
    await new Promise((resolve) => setTimeout(resolve, 32));
    check(
      !document.querySelector("code") &&
        !useIdeStore.getState().browserStatusByTab[tab.id]?.error,
      "Stale inspection after navigation",
    );
    toggle();
    render(null);
    check(
      cancellations === 3,
      "Escape, navigation and unmount should each cancel a picker",
    );
    picks[5].resolve(null);
  } finally {
    window.dream = original;
    render(null);
    useIdeStore.setState({
      browserTabsByProject,
      activeBrowserTabIdByProject,
      browserStatusByTab,
      projects,
    });
  }
}

const providerNav = () =>
  document.querySelector(`nav[aria-label="${messages.common.providers}"]`);

const chooseProviderPage = (name) =>
  flushSync(() =>
    Array.from(providerNav().querySelectorAll("button"))
      .find((button) => button.textContent.startsWith(name))
      .click(),
  );

async function checkShellSetting() {
  const { homeCatalog, settings, settingsSection, setSettings } =
    useIdeStore.getState();
  const { refreshProviderModels } = useIdeStore.getState();
  const home = connectionSupervisor.get();
  const { detectShells } = terminalClient;
  const custom = '"/opt/My Tools/bash" --noprofile';
  const detected = { id: "bash", label: "bash", shellPath: "/bin/bash" };
  const trigger = () =>
    document.querySelector(`[aria-label="${messages.settings.shellPath}"]`);
  try {
    connectionSupervisor.set("ready");
    const mount = () => {
      render(
        <Dialog open>
          <SettingsWorkspace />
        </Dialog>,
      );
    };
    useIdeStore.setState({
      settingsSection: "general",
      refreshProviderModels: async () => {},
      homeCatalog: { loaded: true, error: null },
      settings: { ...settings, shellPath: custom },
      setSettings: (update) =>
        useIdeStore.setState((state) => ({
          settings:
            typeof update === "function" ? update(state.settings) : update,
        })),
    });
    terminalClient.detectShells = async () => [detected];
    mount();
    await waitFor(
      () => trigger() && !trigger().disabled,
      "Shell choices never loaded",
    );
    check(
      useIdeStore.getState().settings.shellPath === custom,
      "Opening Settings changed the shell command",
    );
    check(trigger().innerText.includes(custom), "Custom shell was hidden");
    trigger().click();
    const option = () =>
      Array.from(document.querySelectorAll("[role=option]")).find(
        (el) => el.innerText.trim() === detected.label,
      );
    await waitFor(option, "Missing detected shell");
    option().click();
    await waitFor(
      () => useIdeStore.getState().settings.shellPath === detected.shellPath,
      "Explicit shell choice not saved",
    );
    render(null);
    useIdeStore.setState({ settings: { ...settings, shellPath: "" } });
    mount();
    await waitFor(
      () => trigger() && !trigger().disabled,
      "Missing default shell",
    );
    check(
      trigger().innerText.includes(messages.terminal.systemShell),
      "Default shell shown as an explicit preference",
    );
    trigger().click();
    await waitFor(option, "First shell unavailable");
    option().click();
    await waitFor(
      () => useIdeStore.getState().settings.shellPath === detected.shellPath,
      "First shell could not be selected",
    );
    render(null);
    for (const response of [[], new Error("offline"), null]) {
      let requested = false;
      terminalClient.detectShells = () => {
        requested = true;
        if (response === null) throw new Error("Bridge unavailable");
        if (response instanceof Error) return Promise.reject(response);
        return Promise.resolve(response);
      };
      mount();
      await waitFor(
        () => requested && trigger()?.disabled,
        "Shell detection fallback",
      );
      await new Promise((resolve) => setTimeout(resolve, 32));
      check(
        useIdeStore.getState().settings.shellPath === detected.shellPath &&
          trigger().innerText.includes(detected.shellPath),
        "Shell lost when discovery was unavailable",
      );
      render(null);
    }
  } finally {
    render(null);
    terminalClient.detectShells = detectShells;
    connectionSupervisor.set(home.status, home.error);
    useIdeStore.setState({
      homeCatalog,
      refreshProviderModels,
      settings,
      settingsSection,
      setSettings,
    });
  }
}

async function checkProjectFolder() {
  const state = useIdeStore.getState();
  const home = connectionSupervisor.get();
  const project = createProjectConfig("/old", state.settings);
  const other = createProjectConfig("/taken", state.settings);
  const { projectIcon, hostDirectories, catalogChanges } = apiClient;
  try {
    apiClient.projectIcon = async () => ({ icon: null });
    apiClient.catalogChanges = async ({ projects }) => ({
      projectIds: projects.map((p) => p.id),
      conflicts: [],
    });
    connectionSupervisor.set("ready");
    useIdeStore.setState({
      appReady: true,
      homeCatalog: { loaded: true, error: null },
      refreshProviderModels: async () => {},
      activeProjectId: project.id,
      projects: [project],
      closedProjects: [other],
    });
    render(<ProjectTabs />);
    const open = () =>
      document
        .querySelector('[role="tab"]')
        .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    open();
    const field = () => document.querySelector("#edit-project-folder");
    await waitFor(field, "Edit project has no folder field");
    check(field().value === project.path, "Wrong starting folder");
    const submit = (path) => {
      flushSync(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value",
        ).set.call(field(), path);
        field().dispatchEvent(new Event("input", { bubbles: true }));
      });
      field().form.requestSubmit();
    };
    const delayed = Promise.withResolvers();
    let lookup;
    apiClient.hostDirectories = (_request, { signal }) => {
      lookup = signal;
      return delayed.promise;
    };
    submit("/cancelled");
    await waitFor(() => lookup, "Folder validation did not start");
    const cancel = Array.from(field().form.querySelectorAll("button")).find(
      (button) => button.innerText.trim() === messages.common.cancel,
    );
    check(
      cancel && !cancel.disabled && !cancel.closest("[inert]"),
      "Cancel unavailable during lookup",
    );
    cancel.click();
    await waitFor(
      () => !field() && lookup.aborted,
      "Folder lookup did not cancel",
    );
    delayed.resolve({ path: "/cancelled" });
    apiClient.hostDirectories = async ({ path }) => ({ path });
    open();
    await waitFor(field, "Edit project did not reopen");
    submit(other.path);
    await waitFor(
      () => document.body.innerText.includes(messages.projects.folderTaken),
      "Missing folder conflict",
    );
    check(
      useIdeStore.getState().projects[0].path === project.path,
      "Conflict changed project",
    );
    submit("/new");
    await waitFor(() => !field(), "Folder change did not close the dialog");
    const saved = useIdeStore.getState().projects[0];
    check(
      saved.id === project.id && saved.path === "/new",
      "Folder edit lost project",
    );
  } finally {
    render(null);
    Object.assign(apiClient, { projectIcon, hostDirectories, catalogChanges });
    hostCatalogBaselines.sync().forget({ projectIds: [project.id] });
    useIdeStore.setState(state);
    connectionSupervisor.set(home.status, home.error);
  }
}

function checkProvidersSetting() {
  const {
    cliLatestVersions,
    cliUpgrades,
    homeCatalog,
    providerModels,
    refreshProviderModels,
    settings,
    setSettings,
    settingsSection,
    upgradeCli,
  } = useIdeStore.getState();
  const home = connectionSupervisor.get();
  const { detectShells } = terminalClient;
  try {
    connectionSupervisor.set("ready");
    terminalClient.detectShells = async () => [];
    useIdeStore.setState({
      homeCatalog: { ...homeCatalog, loaded: true },
      providerModels: {
        ...providerModels,
        openai: {
          ...providerModels.openai,
          installed: true,
          models: [
            { id: "first", label: "First" },
            { id: "second", label: "Second" },
            { id: "third", label: "Third" },
          ],
        },
        opencode: {
          ...providerModels.opencode,
          installed: true,
          models: [
            { id: "opencode-go/a", label: "OpenCode Go / A" },
            { id: "opencode-go/b", label: "OpenCode Go / B" },
            { id: "google/c", label: "Google / C" },
            { id: "google/d", label: "Google / D" },
          ],
        },
      },
      refreshProviderModels: async () => {},
      settings: {
        ...settings,
        disabledProviders: [],
        openAiSelectedModels: ["second"],
        openCodeSelectedModels: ["opencode-go/b", "google/c"],
      },
      setSettings: (change) =>
        useIdeStore.setState((state) => ({ settings: change(state.settings) })),
      settingsSection: "general",
    });
    render(
      <Dialog open>
        <SettingsWorkspace />
      </Dialog>,
    );
    flushSync(() => useIdeStore.setState({ settingsSection: "chat" }));
    check(
      document.querySelector("#default-model") &&
        document.querySelector("#default-permission-mode") &&
        document.querySelector("#default-git-generation-model") &&
        document.body.innerText.includes(messages.settings.changeCheckpoints),
      "Chat should hold the defaults for new chats",
    );
    const providers = Array.from(document.querySelectorAll("nav button")).find(
      (button) => button.innerText.trim() === messages.common.providers,
    );
    check(providers, "Missing Providers navigation");
    flushSync(() => providers.click());
    check(
      document.body.innerText.includes(messages.settings.hostLogin) &&
        !document.getElementById("default-model"),
      "Providers should show provider setup without model defaults",
    );
    const nav = providerNav();
    check(
      nav?.querySelectorAll("button").length === ALL_PROVIDERS.length,
      "Every provider should be in the navigation, including uninstalled providers",
    );
    chooseProviderPage("OpenAI");
    const switches = () =>
      Array.from(document.querySelectorAll('section label [role="switch"]'));
    const modelOrder = () =>
      switches()
        .map((item) => `${item.ariaLabel}:${item.ariaChecked}`)
        .join(",");
    check(
      modelOrder() === "Second:true,First:false,Third:false",
      "Selected models should appear first with their switches on",
    );
    switches()[2].focus();
    flushSync(() => switches()[2].click());
    check(
      modelOrder() === "Second:true,Third:true,First:false" &&
        document.activeElement === switches()[1],
      "Turning a model on should move it into the selected group and retain keyboard focus",
    );
    flushSync(() => switches()[0].closest("label").click());
    check(
      modelOrder() === "Third:true,First:false,Second:false",
      "Turning a model off should restore its position in the available list",
    );
    chooseProviderPage("OpenCode");
    check(
      modelOrder() ===
        "OpenCode Go / B:true,Google / C:true,OpenCode Go / A:false",
      "OpenCode selections from all tabs should appear above the active tab's choices",
    );
    chooseProviderPage("OpenAI");
    check(
      modelOrder() === "Third:true,First:false,Second:false",
      "Changing providers should preserve model selections",
    );
    const updateAll = () =>
      Array.from(document.querySelectorAll("button")).find(
        (button) => button.textContent === messages.ui.cliUpdateAll,
      );
    const marked = (selector) =>
      Array.from(nav.querySelectorAll("button"))
        .filter((button) => button.querySelector(selector))
        .map((button) => button.textContent.replace(/\d+$/, ""))
        .join(",");
    const updateDots = () => marked('[role="img"][aria-label]');
    const updateSpinners = () => marked('[role="status"]');
    check(!updateAll(), "Update all should be hidden without CLI updates");
    check(
      !updateDots() && !updateSpinners(),
      "Provider navigation should have no update markers without CLI updates",
    );
    const requested = [];
    const current = useIdeStore.getState();
    const installed = { installed: true, version: "1.0.0" };
    flushSync(() =>
      useIdeStore.setState({
        cliLatestVersions: {
          openai: "2.0.0",
          opencode: "2.0.0",
          anthropic: "2.0.0",
          grok: "1.0.0",
          antigravity: "2.0.0",
        },
        cliUpgrades: {},
        providerModels: {
          ...current.providerModels,
          openai: { ...current.providerModels.openai, ...installed },
          opencode: { ...current.providerModels.opencode, ...installed },
          anthropic: { ...current.providerModels.anthropic, ...installed },
          grok: { ...current.providerModels.grok, ...installed },
          antigravity: {
            ...current.providerModels.antigravity,
            installed: false,
            version: "1.0.0",
          },
        },
        settings: { ...current.settings, disabledProviders: ["anthropic"] },
        upgradeCli: (id) => {
          requested.push(id);
          useIdeStore.setState((state) => ({
            cliUpgrades: { ...state.cliUpgrades, [id]: true },
          }));
          return new Promise(() => {});
        },
      }),
    );
    check(updateAll(), "Available CLI updates should show Update all");
    check(
      updateDots() === "OpenAI,OpenCode" && !updateSpinners(),
      "Providers with an available update should show a dot",
    );
    flushSync(() => updateAll().click());
    check(
      requested.join(",") === "openai,opencode" && updateAll()?.disabled,
      "Update all should start only eligible updates and disable while running",
    );
    check(
      updateSpinners() === "OpenAI,OpenCode" && !updateDots(),
      "Updating providers should show a spinner instead of a dot",
    );
    flushSync(() =>
      useIdeStore.setState({ cliUpgrades: { openai: true, opencode: false } }),
    );
    flushSync(() => updateAll().click());
    check(
      requested.join(",") === "openai,opencode,opencode",
      "Retrying should skip updates already in progress",
    );
    flushSync(() =>
      useIdeStore.setState({
        cliLatestVersions: { openai: "1.0.0", opencode: "1.0.0" },
        cliUpgrades: {},
      }),
    );
    check(!updateAll(), "Update all should disappear once CLIs are current");
    check(
      !updateDots() && !updateSpinners(),
      "Update markers should disappear once CLIs are current",
    );
  } finally {
    render(null);
    terminalClient.detectShells = detectShells;
    useIdeStore.setState({
      cliLatestVersions,
      cliUpgrades,
      homeCatalog,
      providerModels,
      refreshProviderModels,
      settings,
      setSettings,
      settingsSection,
      upgradeCli,
    });
    connectionSupervisor.set(home.status, home.error);
  }
}

async function checkPanel() {
  const { projects, settings } = useIdeStore.getState();
  const project = createProjectConfig("/fictional", settings);
  project.ui = {
    ...project.ui,
    activeChatId: "unused",
    rightPanelView: "stash",
    rightPanelOpen: true,
    panelSizes: { ...project.ui.panelSizes, rightPanelWidth: 400 },
  };
  const savedWidth = () =>
    useIdeStore.getState().projects.find((p) => p.id === project.id).ui
      .panelSizes.rightPanelWidth;
  const mount = (active = true, containerWidth = 1400) =>
    render(
      <div style={{ width: containerWidth, height: 500 }}>
        <CodeWorkspace active={active} project={project} />
      </div>,
    );
  try {
    useIdeStore.setState({ projects: [project] });
    mount();
    const slot = () =>
      Array.from(document.querySelectorAll("[data-sliding-panel-slot]")).find(
        (el) => el.getAttribute("aria-hidden") === "false",
      );
    const track = () => slot()?.querySelector("[data-sliding-panel-track]");
    const width = () => track()?.getBoundingClientRect().width;
    await waitFor(() => width() === 401, "Initial panel size");
    const handle = track().querySelector("button");
    handle.setPointerCapture = () => {};
    const send = (type, clientX) =>
      flushSync(() =>
        handle.dispatchEvent(
          new PointerEvent(type, { bubbles: true, pointerId: 1, clientX }),
        ),
      );
    send("pointerdown", 600);
    send("pointermove", 530);
    await waitFor(() => width() === 471, "Drag did not resize panel");
    window.dispatchEvent(new Event("resize"));
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    check(width() === 471, "Resize event reset the live drag");
    send("lostpointercapture", 530);
    await waitFor(
      () => savedWidth() === 470,
      "Lost capture did not finish the drag",
    );
    send("pointermove", 450);
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    check(width() === 471, "A released pointer resized the panel");
    send("pointerup", 450);
    check(savedWidth() === 470, "A released pointer changed the saved width");
    mount(true, 900);
    await waitFor(() => width() < 471, "Panel failed to fit a smaller window");
    check(savedWidth() === 470, "Shrinking the window changed the preference");
    send("pointerdown", 530);
    send("pointerup", 530);
    check(savedWidth() === 470, "A click saved the clamped panel width");
    mount(false);
    mount();
    await waitFor(() => width() === 471, "Panel size lost on reactivation");
    const expand = () =>
      slot()?.querySelector(`button[aria-label="${messages.common.expand}"]`);
    await waitFor(expand, "Missing expand control");
    send("pointerdown", 530);
    send("pointermove", 500);
    await waitFor(() => width() === 501, "Missing drag before expand");
    flushSync(() => expand().click());
    check(
      savedWidth() === 470 && width() === 1352,
      "Expanding kept an unfinished drag",
    );
    await waitFor(
      () =>
        slot()?.querySelector(
          `button[aria-label="${messages.common.collapse}"]`,
        ),
      "Missing collapse control",
    );
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    await waitFor(() => width() === 471, "Collapse lost saved width");
    track()
      .querySelector("button")
      .dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await waitFor(
      () =>
        savedWidth() === (1400 - 48 - 48 - 1) / 2 &&
        width() === savedWidth() + 1,
      "Equalize did not save width",
    );
    flushSync(() =>
      useIdeStore.getState().setProjectChatHistoryPanelOpen(project.id, true),
    );
    const history = document.querySelector("[data-sliding-panel-track].left-0");
    const resize = history?.querySelector(
      `button[aria-label="${messages.navigation.resizePanel}"]`,
    );
    check(resize, "Missing history resize button");
    const initial = history.getBoundingClientRect().width;
    resize.setPointerCapture = () => {};
    for (const [type, clientX] of [
      ["pointerdown", 100],
      ["pointermove", 80],
      ["pointerup", 80],
    ]) {
      resize.dispatchEvent(
        new PointerEvent(type, { bubbles: true, pointerId: 2, clientX }),
      );
    }
    await waitFor(
      () => history.getBoundingClientRect().width === initial - 20,
      "History width lost on a fast drag",
    );
    check(
      useIdeStore.getState().projects.find((p) => p.id === project.id).ui
        .panelSizes.chatHistoryPanelWidth ===
        initial - 21,
      "History should exclude the handle from saved width",
    );
  } finally {
    render(null);
    useIdeStore.setState({ projects });
  }
}
async function checkUsage() {
  const { homeCatalog, isElectron, providerModels, settings, planUsage } =
    useIdeStore.getState();
  const requests = [];
  const fetchedAt = Date.now() - 60_000;
  apiClient.providerUsageLimits = async ({ provider, planOnly }) => {
    requests.push({ provider, planOnly });
    if (provider === "openai") throw new Error("Run codex login");
    return {
      error:
        provider === "opencode" ? "Unexpected positional argument: 10" : null,
      fetchedAt: new Date(fetchedAt).toISOString(),
      limits: [
        { label: "5h limit", usedPercent: 42.2, resetAfterSeconds: 9060 },
        {
          label: "Weekly limit",
          usedPercent: 80.1,
          resetAt: new Date(fetchedAt + 3 * 86400000).toISOString(),
        },
      ],
    };
  };
  try {
    useIdeStore.setState({
      homeCatalog: { loaded: true, error: null },
      planUsage: {},
      providerModels: {
        ...providerModels,
        ...Object.fromEntries(
          ALL_PROVIDERS.map((id) => [
            id,
            { ...providerModels[id], installed: id !== "grok" },
          ]),
        ),
      },
      settings: { ...settings, disabledProviders: ["antigravity"] },
    });
    render(
      <>
        <WorkspaceNavRail />
        <UsageDialog />
      </>,
    );
    const button = (label) =>
      document.querySelector(`button[aria-label="${label}"]`);
    const usage = button(messages.usage.title);
    check(
      usage &&
        usage.getBoundingClientRect().bottom <=
          button(messages.common.settings).getBoundingClientRect().top,
      "Usage should sit above Settings",
    );
    check(!requests.length, "Closed usage should not poll");
    flushSync(() => usage.click());
    const dialog = () => document.querySelector('[role="dialog"]');
    await waitFor(
      () =>
        dialog()?.innerText.includes("Run codex login") &&
        dialog().innerText.includes("42% used"),
      "A failed provider should not hide the other limits",
    );
    check(
      requests.every((read) => read.planOnly) &&
        requests.map((read) => read.provider).join() ===
          "anthropic,openai,opencode",
      "Only enabled installed plans should be requested",
    );
    const cards = dialog().querySelectorAll("section");
    check(
      cards[2].innerText.includes("42% used") &&
        !cards[2].innerText.includes("Unexpected positional argument"),
      "A legacy local stats error should not appear alongside valid Go limits",
    );
    const title = dialog().querySelector('[data-slot="dialog-title"]');
    const close = button(messages.common.close);
    check(
      title?.textContent === messages.usage.title &&
        title.offsetHeight > 1 &&
        close.getBoundingClientRect().left >
          title.getBoundingClientRect().right &&
        close.getBoundingClientRect().bottom <=
          cards[0].getBoundingClientRect().top &&
        !button(messages.emptyProject.openProviders),
      "Usage should have a visible title and a top-right close button without a settings shortcut",
    );
    check(
      Array.from(
        cards,
        (card) => card.querySelector("h3").textContent,
      ).join() === "Claude Code,Codex CLI,OpenCode Go",
      "Usage card order",
    );
    check(
      cards[0].querySelector("time").dateTime ===
        new Date(fetchedAt + 9060_000).toISOString(),
      "Relative resets should be anchored to the cached fetch time",
    );
    check(
      cards[0].querySelectorAll("span[aria-hidden] > span").length === 12,
      "Five hourly and seven daily dots",
    );
    const bars = cards[0].querySelectorAll("div[style*='width']");
    const themeColor = (token) => {
      const { style } = document.createElement("span");
      style.color = getComputedStyle(cards[0]).getPropertyValue(token);
      return style.color;
    };
    check(
      getComputedStyle(bars[0]).backgroundColor === themeColor("--primary") &&
        getComputedStyle(bars[1]).backgroundColor ===
          themeColor("--destructive"),
      "Usage colors should use the unrounded percentage",
    );
    check(
      dialog().scrollWidth <= dialog().clientWidth,
      "Usage should fit the window",
    );
    flushSync(() => close.click());
    check(!dialog(), "Usage should close");
    flushSync(() => usage.click());
    check(
      dialog()?.innerText.includes("42% used") &&
        !dialog().querySelector('[role="status"]') &&
        requests.length === 3,
      "Reopening usage should paint cached cards immediately without polling again",
    );
    const reload = button(messages.common.refresh);
    const refreshBusy = () => {
      const control = button(messages.common.refresh);
      return control.disabled && control.querySelector('[role="status"]');
    };
    check(
      reload &&
        !reload.disabled &&
        reload.offsetWidth === 24 &&
        reload.querySelector("svg").clientWidth === 14 &&
        reload.getBoundingClientRect().right <=
          button(messages.common.close).getBoundingClientRect().left,
      "Usage refresh should have a 14px icon in a 24px button next to Close",
    );
    const delayed = Promise.withResolvers();
    apiClient.providerUsageLimits = async (request) => {
      requests.push(request);
      if (request.provider === "anthropic") return delayed.promise;
      return { limits: [{ label: "5h limit", usedPercent: 17 }] };
    };
    flushSync(() => reload.click());
    const refreshing = () => dialog().querySelectorAll('h3 [role="status"]');
    check(
      refreshBusy() &&
        reload.querySelector('[role="status"]').clientWidth === 14 &&
        refreshing().length === 3 &&
        requests.length === 6 &&
        requests.slice(3).every((read) => read.force && read.planOnly),
      "Manual refresh should force all displayed plans and show header spinners",
    );
    await waitFor(
      () => refreshing().length === 1,
      "Each provider spinner should stop independently",
    );
    const slowCard = dialog().querySelector("section");
    flushSync(() => reload.click());
    check(
      refreshBusy() && requests.length === 6,
      "Refresh should keep spinning and reject another click until the last provider finishes",
    );
    check(
      slowCard.innerText.includes("42% used") &&
        dialog().innerText.includes("17% used") &&
        refreshing()[0].getBoundingClientRect().right >
          slowCard.getBoundingClientRect().right - 20,
      "Only the slow card should keep its top-right spinner and cached values",
    );
    delayed.resolve({ limits: [{ label: "5h limit", usedPercent: 53 }] });
    await waitFor(
      () =>
        !reload.disabled &&
        !dialog().querySelector('[role="status"]') &&
        slowCard.innerText.includes("53% used"),
      "The last result should end the refresh",
    );
    flushSync(() => button(messages.common.close).click());
    flushSync(() =>
      useIdeStore.setState({
        providerModels: {
          ...providerModels,
          fetchedAt: new Date().toISOString(),
        },
      }),
    );
    flushSync(() => usage.click());
    await waitFor(
      () => dialog()?.innerText.includes(messages.usage.noProviders),
      "Missing empty usage hint",
    );
    flushSync(() => button(messages.common.close).click());
    const refresh = Promise.withResolvers();
    apiClient.providerUsageLimits = ({ provider }) => {
      requests.push({ provider });
      return refresh.promise;
    };
    flushSync(() =>
      useIdeStore.setState({
        homeCatalog: { loaded: false, error: null },
        providerModels: { ...providerModels, fetchedAt: null },
        settings: { ...settings, disabledProviders: [] },
        planUsage: {
          antigravity: {
            fetchedAt: "2025-01-01T00:00:00.000Z",
            limits: [{ label: "5h limit", usedPercent: 37 }],
          },
        },
      }),
    );
    flushSync(() => usage.click());
    const cached = () => dialog()?.innerText.includes("37% used");
    check(
      cached() && !dialog().querySelector('[role="status"]'),
      "Restored usage should paint before the provider listing arrives",
    );
    flushSync(() =>
      useIdeStore.setState({
        homeCatalog: { loaded: true, error: null },
      }),
    );
    check(
      requests.at(-1)?.provider === "antigravity" &&
        cached() &&
        refreshing().length === 1 &&
        refreshBusy() &&
        dialog().querySelectorAll('[role="status"]').length === 2,
      "Antigravity should stay visible while refreshing after reconnect",
    );
    refresh.resolve({
      status: "unavailable",
      error: "CLI unavailable",
      limits: [],
    });
    await waitFor(
      () =>
        cached() &&
        !button(messages.common.refresh).disabled &&
        !dialog().querySelector('[role="status"]') &&
        dialog().innerText.includes("CLI unavailable"),
      "A failed read should leave cached usage visible",
    );
    flushSync(() => button(messages.common.close).click());
    const originalOpen = window.open;
    const frame = document.createElement("iframe");
    frame.style.cssText =
      "position:fixed;left:-9999px;width:440px;height:360px";
    document.body.append(frame);
    let closed = false;
    try {
      const child = frame.contentWindow;
      const fakePopup = {
        get closed() {
          return closed;
        },
        document: child.document,
        addEventListener: child.addEventListener.bind(child),
        removeEventListener: child.removeEventListener.bind(child),
        close: () => {
          closed = true;
        },
        focus: () => {},
      };
      window.open = () => {
        closed = false;
        return fakePopup;
      };
      flushSync(() => useIdeStore.setState({ isElectron: true }));
      flushSync(() => usage.click());
      flushSync(() => button(messages.usage.detach).click());
      const popupMain = child.document.querySelector("main");
      const popupHeader = popupMain?.querySelector(
        '[data-slot="dialog-header"]',
      );
      const popupClose = popupMain?.querySelector(
        `button[aria-label="${messages.common.close}"]`,
      );
      await waitFor(
        () =>
          popupHeader &&
          popupClose &&
          child.getComputedStyle(popupHeader).webkitAppRegion === "drag" &&
          child.getComputedStyle(popupClose.parentElement).webkitAppRegion ===
            "no-drag",
        "Detached usage window in Electron should have a draggable frameless header and non-draggable controls",
      );
      check(
        !dialog() && popupMain && popupClose,
        "Detached usage window in Electron should render in the popup with a close button",
      );
      flushSync(() => popupClose.click());
      check(
        closed && !child.document.querySelector("main"),
        "Closing the frameless usage window should close the popup and unmount its portal",
      );
    } finally {
      window.open = originalOpen;
      frame.remove();
    }
  } finally {
    render(null);
    useIdeStore.setState({
      homeCatalog,
      isElectron,
      providerModels,
      settings,
      planUsage,
    });
  }
}

window.checkRenderer = async () => {
  const originalApi = {
    providerUsageLimits: apiClient.providerUsageLimits,
    gitWorktreeCompareDiff: apiClient.gitWorktreeCompareDiff,
    skills: apiClient.skills,
    claudeSkillLinks: apiClient.claudeSkillLinks,
    readSkill: apiClient.readSkill,
    gitStatus: apiClient.gitStatus,
  };
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  for (const theme of ["light", "dark"]) {
    try {
      document.documentElement.className = theme;
      await checkComparison();
      checkApproval();
      await checkCopies();
      await checkChatSkillMentions();
      await checkChatFiles(theme);
      await checkRemountedComposer(theme);
      await checkSkills(theme);
      await checkPull(theme);
      await checkInspector();
      await checkPanel();
      await checkShellSetting();
      await checkProjectFolder();
      await checkUsage();
      checkProvidersSetting();
      await checkSettingsHost({ check, render, waitFor });
      await checkSettingsConnections({ check, render, waitFor });
      await checkBots({ check, render, theme, waitFor });
      await checkSchedules({ check, render, theme, waitFor });
      await checkImagine({ check, render, theme, waitFor });
    } finally {
      render(null);
      Object.assign(apiClient, originalApi);
      if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
      else Reflect.deleteProperty(navigator, "clipboard");
    }
  }
};
