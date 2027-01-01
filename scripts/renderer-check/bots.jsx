import { BotsSidebar } from "@/components/ide/bots/bots-sidebar";
import { startChatRuntime } from "@/components/ide/chat/chat-runtime";
import { useIdeStore } from "@/components/ide/ide-store";
import { ProjectWorkspace } from "@/components/ide/project-workspace";
import messages from "@/i18n/messages/en.json";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { createChatConfig, createProjectConfig } from "@/lib/ide-defaults";

const FILES = {
  "notes/summary.md":
    "# Findings\n\nThe numbers are in [the table](../totals.csv).\n\n![June](../chart.svg)\n\n[Site](https://example.test/)",
  "totals.csv": "month,total\nJune,42\n",
};
const LISTED = {
  ".": ["chart.svg", "notes", "report.docx", "totals.csv"],
  notes: ["notes/summary.md"],
};
const CHART =
  '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 64 40"><rect width="64" height="40" fill="#cde"/><path d="M4 36V20h10v16M20 36V10h10v26M36 36V4h10v32" fill="#357"/></svg>';

const call = (id, type, input, output = "ok") => ({
  input,
  output,
  state: "output-available",
  toolCallId: id,
  type,
});

/** Shows the files a bot's replies made, and opens them beside its chat. */
export async function checkBots({ check, render, theme, waitFor }) {
  const original = useIdeStore.getState();
  const originalFetch = window.fetch;
  const home = connectionSupervisor.get();
  const project = {
    ...createProjectConfig(`/bots/${theme}`, original.settings),
    name: "Analyst",
    standalone: { createdAt: "2026-01-01T00:00:00Z", kind: "dream.bot" },
  };
  const chat = {
    ...createChatConfig(project, { title: "June numbers" }),
    messageCount: 2,
  };
  const other = {
    ...createChatConfig(project, { title: "Another chat" }),
    messageCount: 1,
  };
  project.ui = {
    ...project.ui,
    activeChatId: chat.id,
    openChatIds: [chat.id],
    // Left open by a version whose Bots view had the panels.
    rightPanelOpen: true,
    rightPanelView: "terminal",
  };
  const closedTerminals = [];
  let checkpointReads = 0;
  window.fetch = async (input, init) => {
    const url = new URL(String(input), "http://fixture");
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const query = (name) => url.searchParams.get(name) ?? body?.[name];
    switch (url.pathname) {
      case "/api/checkpoint-changes":
        checkpointReads += 1;
        return Response.json({
          complete: true,
          files: ["chart.svg", "report.docx"].map((filePath) => ({
            additions: 0,
            binary: true,
            deletions: 0,
            filePath,
            modifiedSince: false,
            previousPath: null,
            status: "added",
          })),
        });
      case "/api/project-directory":
        return Response.json({
          entries: (LISTED[query("directory")] ?? []).map((path) => ({
            kind: path.includes(".") ? "file" : "directory",
            name: path.split("/").at(-1),
            path,
          })),
        });
      case "/api/project-file-raw":
        return new Response(CHART, {
          headers: { "content-type": "image/svg+xml" },
        });
      case "/api/project-file": {
        const filePath = query("filePath");
        return FILES[filePath]
          ? Response.json({
              content: FILES[filePath],
              filePath,
              lineEnding: "lf",
              readOnlyReason: null,
              writable: true,
            })
          : Response.json({ error: "Binary file." }, { status: 415 });
      }
      case "/api/chat/queue":
        return Response.json({ paused: false, runs: [] });
      default:
        return new Response("{}", { status: 404 });
    }
  };
  const stopRuntime = startChatRuntime();
  const root = () => document.querySelector("#root");
  const viewer = () => root().querySelector("aside[aria-label]");
  const shown = (label) =>
    [...root().querySelectorAll("button, a")].find(
      (item) =>
        !item.closest("[inert]") &&
        (item.title === label || item.innerText.trim() === label),
    );
  const card = (file) =>
    [...root().querySelectorAll("button[title]")].find(
      (item) => item.title === file && !item.closest("[inert]"),
    );
  const viewerIsOpen = () =>
    Boolean(viewer()?.querySelector("[data-sliding-panel-slot]:not([inert])"));
  const composer = () =>
    root().querySelector('textarea[name="message"]:not([inert] *)');
  try {
    connectionSupervisor.set("ready");
    useIdeStore.setState({
      activeProjectId: project.id,
      chats: [chat, other],
      closeProjectTerminal: async (projectId, sessionId) => {
        closedTerminals.push(sessionId);
        useIdeStore.setState({
          projectTerminalSessionIds: { [projectId]: [] },
        });
      },
      homeCatalog: { error: null, loaded: true },
      messagesByChatId: {
        [chat.id]: [
          {
            id: "ask",
            parts: [{ text: "Sum up June", type: "text" }],
            role: "user",
          },
          {
            id: "reply",
            metadata: { checkpointId: `made-${theme}`, provider: "anthropic" },
            parts: [
              call("1", "tool-Write", {
                content: "x",
                file_path: `${project.path}/notes/summary.md`,
              }),
              call("2", "tool-Write", { content: "x", file_path: "gone.txt" }),
              call("3", "tool-Bash", { command: "python report.py" }),
              {
                text: "Done. The totals are in [totals.csv](totals.csv).",
                type: "text",
              },
            ],
            role: "assistant",
          },
        ],
        [other.id]: [
          {
            id: "other",
            parts: [{ text: "Something else", type: "text" }],
            role: "user",
          },
        ],
      },
      projects: [project],
      projectTerminalSessionIds: { [project.id]: ["old-shell"] },
      stateHydrated: true,
    });
    render(
      <div className="flex h-screen bg-surface-50 text-foreground dark:bg-surface-900">
        <div className="relative w-64 shrink-0">
          <BotsSidebar project={project} />
        </div>
        <div className="min-w-0 flex-1">
          <ProjectWorkspace active project={project} />
        </div>
      </div>,
    );

    await waitFor(
      () =>
        card("notes/summary.md") &&
        card("report.docx") &&
        card("chart.svg")?.querySelector("img") &&
        card("gone.txt")?.disabled,
      "A reply should show the files it made",
    );
    check(
      card("gone.txt").innerText.includes(messages.chat.fileDeleted) &&
        !viewerIsOpen() &&
        checkpointReads === 1,
      "A deleted file should say so, and no file opens by itself",
    );
    const icons = root().querySelectorAll(
      ["files", "globe", "square-terminal", "inbox"]
        .map((icon) => `button svg.lucide-${icon}`)
        .join(),
    );
    check(icons.length === 0, "A bot should offer no workspace panels");
    check(
      closedTerminals.join() === "old-shell",
      `A bot's old terminal should be stopped once: ${closedTerminals}`,
    );

    card("notes/summary.md").click();
    await waitFor(
      () =>
        viewerIsOpen() &&
        viewer().querySelector("h1")?.innerText === "Findings" &&
        viewer().querySelector('img[alt="June"]') &&
        shown("the table"),
      `A Markdown file should open as it reads: ${viewer()?.innerText}`,
    );
    check(composer(), "The chat should stay beside the file");

    shown("the table").click();
    await waitFor(
      () =>
        viewer().ariaLabel === "totals.csv" &&
        viewer().querySelector(".cm-content")?.innerText.includes("June,42"),
      `A document's link should open the file it names: ${viewer().innerText}`,
    );
    check(
      viewer().querySelector(".cm-content").contentEditable === "false",
      "The viewer should be read-only",
    );

    shown(messages.imagine.useInChat).click();
    await waitFor(
      () =>
        composer().value.includes("totals.csv") &&
        document.activeElement === composer(),
      "Using a file should mention it in the message",
    );

    card("report.docx").click();
    await waitFor(
      () => viewer().innerText.includes(messages.chat.noFilePreview),
      "A file that cannot be read as text should say so",
    );
    card("chart.svg").click();
    await waitFor(
      () => viewer().querySelector('img[alt="chart.svg"]'),
      "An image should show as a picture",
    );

    // Escape in the composer is the composer's; elsewhere it closes the file.
    const pressEscape = (target) =>
      target.dispatchEvent(
        new KeyboardEvent("keydown", {
          bubbles: true,
          cancelable: true,
          key: "Escape",
        }),
      );
    pressEscape(composer());
    check(viewerIsOpen(), "Escape in the composer should leave the file open");
    pressEscape(document.body);
    await waitFor(() => !viewerIsOpen(), "Escape should close the file");

    // A file the reply links opens in the same place.
    [...root().querySelectorAll("a")]
      .find((link) => link.innerText.trim() === "totals.csv")
      .click();
    await waitFor(
      () => viewerIsOpen() && viewer().ariaLabel === "totals.csv",
      "A link in the reply should open its file beside the chat",
    );
    shown(messages.common.closePanel).click();
    await waitFor(() => !viewerIsOpen(), "The close button should close it");

    // Another chat of the bot is shown alone, and the first one comes back.
    const show = (activeChatId) =>
      useIdeStore.setState((state) => ({
        projects: state.projects.map((item) => ({
          ...item,
          ui: { ...item.ui, activeChatId, openChatIds: [activeChatId] },
        })),
      }));
    show(other.id);
    await waitFor(
      () => composer()?.closest(`#chat-panel-${other.id}`),
      "Another chat should show in place of the first",
    );
    check(!card("report.docx"), "A hidden chat should not take input");
    show(chat.id);
    await waitFor(() => card("report.docx"), "The first chat should return");
    check(checkpointReads === 1, "A settled reply's files are read once");
  } finally {
    render(null);
    stopRuntime();
    window.fetch = originalFetch;
    connectionSupervisor.set(home.status, home.error);
    useIdeStore.setState(original, true);
  }
}
