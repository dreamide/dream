import { BotsSidebar } from "@/components/ide/bots/bots-sidebar";
import { useSchedulesStore } from "@/components/ide/bots/schedules-store";
import { startChatRuntime } from "@/components/ide/chat/chat-runtime";
import { useIdeStore } from "@/components/ide/ide-store";
import { ProjectWorkspace } from "@/components/ide/project-workspace";
import {
  forgetHostCapabilities,
  rememberHostCapabilities,
} from "@/components/ide/store/host-capabilities";
import messages from "@/i18n/messages/en.json";
import { apiClient } from "@/lib/api-client";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { createChatConfig, createProjectConfig } from "@/lib/ide-defaults";

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const text = messages.schedules;

/** Schedules a bot's prompt in the right panel and lists what it started. */
export async function checkSchedules({ check, render, theme, waitFor }) {
  const original = useIdeStore.getState();
  const originalApi = { ...apiClient };
  const originalFetch = window.fetch;
  const home = connectionSupervisor.get();
  const project = {
    ...createProjectConfig(`/schedules/${theme}`, original.settings),
    model: "second",
    name: "Reporter",
    provider: "openai",
    standalone: { createdAt: "2026-01-01T00:00:00Z", kind: "dream.bot" },
  };
  const own = {
    ...createChatConfig(project, { title: "How is June?" }),
    messageCount: 2,
  };
  const digest = {
    createdAt: "2026-06-01T08:00:00.000Z",
    enabled: true,
    id: "digest",
    kind: "cron",
    model: "second",
    modelSpeed: "standard",
    nextAt: "2099-01-01T08:00:00.000Z",
    permissionMode: "full-access",
    projectId: project.id,
    prompt: "Sum up the news.\nThree lines.",
    provider: "openai",
    reasoningEffort: null,
    references: [],
    skills: [],
    skipped: {
      chatId: "digest-6",
      chatStartedAt: "2026-06-06T08:00:00.000Z",
      count: 1,
      lastAt: "2026-06-07T08:00:00.000Z",
      reason: "waiting",
    },
    spec: "0 8 * * 1-5",
    timezone,
    title: "Morning digest",
    updatedAt: "2026-06-01T08:00:00.000Z",
  };
  const once = {
    ...digest,
    id: "once",
    kind: "once",
    nextAt: null,
    prompt: "Check the launch",
    skipped: null,
    spec: "2026-06-02T08:00:00.000Z",
    title: "",
  };
  const weekly = {
    ...digest,
    id: "weekly",
    prompt: "Plan the week",
    skipped: null,
    spec: "0 8 * * 1,3",
    title: "Weekly plan",
  };
  const started = (day, schedule = digest, fields = {}) => ({
    ...createChatConfig(project, {
      title: schedule.title || schedule.prompt.split("\n")[0],
    }),
    createdAt: `2026-06-0${day}T08:00:00.000Z`,
    id: `${schedule.id}-${day}`,
    messageCount: 2,
    schedule: {
      dueAt: `2026-06-0${day}T08:00:00.000Z`,
      id: schedule.id,
      late: false,
      name: schedule.title || schedule.prompt.split("\n")[0],
      runId: `run-${day}`,
      skipped: null,
      startedAt: `2026-06-0${day}T08:00:00.000Z`,
      unread: false,
      ...fields,
    },
  });
  const chats = [
    own,
    ...[1, 2, 3, 4, 5].map((day) => started(day)),
    started(6, digest, {
      late: true,
      startedAt: "2026-06-06T10:42:00.000Z",
      unread: true,
    }),
    started(2, once),
  ];
  project.ui = {
    ...project.ui,
    activeChatId: own.id,
    openChatIds: [own.id],
  };
  const calls = [];
  let list = [digest, weekly, once];
  const answer = (name, change) => async (input) => {
    calls.push([name, input]);
    list = change(input) ?? list;
    return { schedules: list };
  };
  Object.assign(apiClient, {
    chatSeen: async ({ chatId }) => {
      calls.push(["seen", chatId]);
      return { ok: true };
    },
    createSchedule: answer("create", ({ projectId, ...fields }) => [
      ...list,
      { ...digest, ...fields, id: "new", projectId, skipped: null },
    ]),
    deleteSchedule: answer("delete", ({ id }) =>
      list.filter((schedule) => schedule.id !== id),
    ),
    pauseSchedule: answer("pause", ({ id, paused }) =>
      list.map((schedule) =>
        schedule.id === id
          ? { ...schedule, enabled: !paused, nextAt: null }
          : schedule,
      ),
    ),
    schedules: answer("list", () => undefined),
    startSchedule: async ({ id }) => {
      calls.push(["start", id]);
      return { chatId: "started" };
    },
    updateSchedule: answer("update", ({ id, ...fields }) =>
      list.map((schedule) =>
        schedule.id === id ? { ...schedule, ...fields } : schedule,
      ),
    ),
  });
  const called = (name) =>
    calls.filter(([call]) => call === name).map(([, input]) => input);
  window.fetch = async (input) =>
    new URL(String(input), "http://fixture").pathname === "/api/chat/queue"
      ? Response.json({ paused: false, runs: [] })
      : new Response("{}", { status: 404 });
  const stopRuntime = startChatRuntime();

  const root = () => document.querySelector("#root");
  const sidebar = () => root().querySelector("aside");
  const panel = () =>
    root().querySelector(`section[aria-label="${text.title}"]:not([inert] *)`);
  const named = (label) =>
    [...document.querySelectorAll('button, [role="menuitem"]')].find(
      (item) =>
        !item.closest("[inert]") &&
        (item.ariaLabel === label || item.innerText.trim() === label),
    );
  const press = async (label) => {
    await waitFor(() => named(label), `Missing “${label}”`);
    named(label).click();
  };
  const dialog = () => document.querySelector('[role="dialog"]');
  const field = (label) =>
    dialog()?.querySelector(`input[aria-label="${label}"]:not([inert] *)`);
  const prompt = () => dialog()?.querySelector('textarea[name="message"]');
  const composer = () =>
    root().querySelector('textarea[name="message"]:not([inert] *)');
  const type = (element, value) => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(element),
      "value",
    ).set.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const menu = async (name) => {
    // The last menu's items stay on screen while it closes.
    await waitFor(
      () => !document.querySelector('[role="menu"]'),
      "The last menu should close",
    );
    await press(text.actions.replace("{name}", name));
  };
  try {
    connectionSupervisor.set("ready");
    rememberHostCapabilities(["schedules", "schedule-titles"]);
    useIdeStore.setState({
      activeProjectId: project.id,
      chats,
      homeCatalog: { error: null, loaded: true },
      messagesByChatId: Object.fromEntries(
        chats.map(({ id, title }) => [
          id,
          [
            {
              id: `ask-${id}`,
              parts: [{ text: title, type: "text" }],
              role: "user",
            },
            {
              id: `reply-${id}`,
              parts: [{ text: "Here it is.", type: "text" }],
              role: "assistant",
            },
          ],
        ]),
      ),
      projects: [project],
      providerModels: {
        ...original.providerModels,
        openai: {
          ...original.providerModels.openai,
          installed: true,
          models: [
            { id: "first", label: "First" },
            { id: "second", label: "Second" },
          ],
        },
      },
      settings: {
        ...original.settings,
        disabledProviders: [],
        openAiSelectedModels: ["first", "second"],
      },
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

    // The sidebar includes scheduled chats. The panel also groups them by schedule.
    await press(text.title);
    await waitFor(
      () => panel()?.innerText.includes("Weekdays"),
      `The bot's schedules should be listed: ${panel()?.innerText}`,
    );
    const schedules = panel().innerText;
    check(
      schedules.includes("Morning digest") &&
        schedules.includes("Check the launch") &&
        schedules.includes(text.done) &&
        schedules.includes("still waiting for you"),
      `A schedule should say what it does and what it passed over: ${schedules}`,
    );
    check(
      schedules.includes("Jun 6") &&
        !schedules.includes("Jun 1,") &&
        sidebar().innerText.includes("How is June?") &&
        sidebar().innerText.includes("Morning digest"),
      `Scheduled chats should appear in the sidebar and under their schedule, latest first: ${schedules}`,
    );
    await press(messages.aiElements.showMore);
    await waitFor(
      () => panel().innerText.includes("Jun 1,"),
      "Older chats should be a click away",
    );

    // A new schedule has a separate prompt.
    type(composer(), "Chat draft");
    await press(text.new);
    await waitFor(() => field(text.time), "The form should ask for a time");
    check(
      !dialog()?.innerText.includes(messages.chat.permissions),
      "Schedules should not offer a permission selector",
    );
    check(prompt().value === "", "The form should start with a blank prompt");
    await press(messages.common.cancel);
    await waitFor(() => !dialog(), "Cancel should close the dialog");
    check(
      composer().value === "Chat draft",
      "Cancel should leave the prompt in the composer",
    );
    await press(text.new);
    await waitFor(() => field(text.time), "The form should open again");
    type(prompt(), "Write the weekly report");
    await waitFor(
      () => named(text.create).disabled,
      "Without a title there is nothing to create",
    );
    type(field(messages.common.title), "Weekly report");
    type(field(text.time), "");
    await waitFor(
      () => named(text.create).disabled,
      "Without a time there is nothing to create",
    );
    type(field(text.time), "07:30");
    await waitFor(
      () =>
        !named(text.create).disabled &&
        dialog()?.innerText.includes(text.next.replace("{time}", "")),
      "The form should show the next time",
    );
    const enter = new KeyboardEvent("keydown", {
      bubbles: true,
      cancelable: true,
      key: "Enter",
    });
    prompt().dispatchEvent(enter);
    check(
      !enter.defaultPrevented && called("create").length === 0,
      "Enter should start a new line in the form",
    );
    await press(text.create);
    await waitFor(
      () => !dialog() && composer()?.value === "Chat draft",
      "Creating should leave the chat draft in place",
    );
    const [created] = called("create");
    check(
      created.title === "Weekly report" &&
        created.prompt === "Write the weekly report" &&
        created.kind === "cron" &&
        created.spec === "30 7 * * *" &&
        created.timezone === timezone &&
        created.model === "second" &&
        created.permissionMode === "full-access" &&
        created.projectId === project.id,
      `The schedule should be what the form said: ${JSON.stringify(created)}`,
    );
    await waitFor(
      () => panel().innerText.includes("Weekly report"),
      "The new schedule should be listed",
    );

    // Its menu.
    await menu("Morning digest");
    await press(text.runNow);
    await waitFor(() => called("start")[0] === "digest", "It should start now");
    await menu("Morning digest");
    await press(text.pause);
    await waitFor(
      () => panel().innerText.includes(text.paused),
      "A paused schedule should say so",
    );
    await menu("Morning digest");
    await press(messages.common.edit);
    await waitFor(
      () =>
        field(messages.common.title)?.value === digest.title &&
        prompt()?.value === digest.prompt &&
        field(text.time),
      "Edit should open the form filled in",
    );
    check(field(text.time).value === "08:00", "The form should have its time");
    type(field(messages.common.title), "Weekly digest");
    type(prompt(), "Sum up the week.");
    await waitFor(
      () => prompt().value === "Sum up the week.",
      "The prompt should change",
    );
    await press(messages.common.save);
    await waitFor(
      () => !dialog() && panel().innerText.includes("Weekly digest"),
      "Saving should change the schedule",
    );
    check(
      called("update")[0].id === "digest" &&
        called("update")[0].title === "Weekly digest" &&
        called("update")[0].spec === "0 8 * * 1-5",
      "An edit should keep the times it left alone",
    );

    await menu("Weekly plan");
    await press(messages.common.edit);
    await waitFor(() => named("Mon"), "Days should be offered");
    check(
      [...dialog().querySelectorAll('[aria-pressed="true"]')]
        .map((item) => item.innerText.trim())
        .filter(Boolean)
        .join() === "Mon,Wed" &&
        document.activeElement === field(messages.common.title),
      "Its days should be chosen, and its title ready to type in",
    );
    named("Fri").click();
    await waitFor(
      () => named("Fri").ariaPressed === "true",
      "Another day can be chosen",
    );
    await press(messages.common.save);
    await waitFor(
      () => !dialog() && panel().innerText.includes("Mon, Wed, Fri 8:00"),
      "Its days should change",
    );

    // A chat it started late says so, and the Host hears it was seen.
    check(called("seen").length === 0, "Nothing was opened yet");
    [...panel().querySelectorAll("button")]
      .find((item) => item.innerText.includes("Jun 6"))
      .click();
    await waitFor(
      () => root().innerText.includes("because Dream wasn’t running"),
      "A late chat should say why",
    );
    await waitFor(
      () => called("seen").join() === "digest-6",
      "Opening a chat should mark it as read",
    );

    // Deleted, a schedule leaves its chats with the others.
    await menu("Weekly digest");
    await press(messages.common.delete);
    await waitFor(
      () => document.querySelector('[role="alertdialog"]'),
      "Deleting should ask first",
    );
    [...document.querySelectorAll('[role="alertdialog"] button')]
      .find((item) => item.innerText.trim() === messages.common.delete)
      .click();
    await waitFor(
      () =>
        !panel().innerText.includes("Weekly digest") &&
        sidebar().innerText.includes("Morning digest"),
      "A deleted schedule's chats should stay, among the others",
    );
  } finally {
    render(null);
    stopRuntime();
    forgetHostCapabilities();
    useSchedulesStore.setState({ byProject: {} });
    window.fetch = originalFetch;
    Object.assign(apiClient, originalApi);
    connectionSupervisor.set(home.status, home.error);
    useIdeStore.setState(original, true);
  }
}
