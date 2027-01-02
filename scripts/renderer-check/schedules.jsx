import { useBotsView } from "@/components/ide/bots/bots-view";
import { useSchedulesStore } from "@/components/ide/bots/schedules-store";
import { startChatRuntime } from "@/components/ide/chat/chat-runtime";
import { useIdeStore } from "@/components/ide/ide-store";
import {
  forgetHostCapabilities,
  rememberHostCapabilities,
} from "@/components/ide/store/host-capabilities";
import messages from "@/i18n/messages/en.json";
import { apiClient } from "@/lib/api-client";
import { connectionSupervisor } from "@/lib/connections/runtime";
import { createChatConfig, createProjectConfig } from "@/lib/ide-defaults";
import { BotsView } from "./bots-view";

const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
const text = messages.schedules;
const bots = messages.bots;

/** Lists what the bots did by day, opens it, and schedules and makes bots. */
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
  const editor = {
    ...createProjectConfig(`/schedules/editor-${theme}`, original.settings),
    name: "Editor",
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
    {
      ...createChatConfig(editor, { title: "Shorten my post" }),
      createdAt: "2026-06-03T12:00:00.000Z",
      messageCount: 2,
      updatedAt: "2026-06-03T12:00:00.000Z",
    },
    createChatConfig(editor, { title: "Unused draft" }),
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
    if (name === "list" && input.projectId !== project.id)
      return { schedules: [] };
    list = change(input) ?? list;
    return { schedules: list };
  };
  Object.assign(apiClient, {
    catalogChanges: async (changes) => {
      calls.push(["commit", changes]);
      return {
        chatIds: (changes.chats ?? []).map(({ id }) => id),
        conflicts: [],
        projectIds: (changes.projects ?? []).map(({ id }) => id),
        removedChatIds: [],
        removedProjectIds: [],
      };
    },
    createKindFolder: async ({ name }) => ({ path: `/schedules/${name}` }),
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
  const sidebar = () =>
    root().querySelector(`nav[aria-label="${messages.workspace.bots}"]`);
  const bot = (name) =>
    [...sidebar().querySelectorAll("button")].find((item) =>
      item.innerText.includes(name),
    );
  // What is beside the sidebar: the results, a chat or the page for a bot.
  const page = () =>
    root().querySelector("[data-bot-chat]") ??
    sidebar().closest("aside").parentElement.nextElementSibling;
  const result = (label) =>
    [...page().querySelectorAll("section button")].find(
      (item) => item.querySelector("time") && item.innerText.includes(label),
    );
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
    rememberHostCapabilities(["chat-prompts", "schedules", "schedule-titles"]);
    useIdeStore.setState({
      activeProjectId: null,
      appView: "bots",
      chats,
      closedProjects: [editor],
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
    render(<BotsView />);

    // Every bot's results, by day, with what comes next above them.
    await waitFor(
      () => bot("Reporter")?.innerText.includes("Next: ") && result("Shorten"),
      `Bots should be listed with their results: ${root().innerText}`,
    );
    const everything = page().innerText;
    check(
      everything.includes(bots.comingUp) &&
        everything.includes("Weekly plan") &&
        everything.indexOf("June 6") < everything.indexOf("June 5") &&
        everything.includes("How is June?") &&
        !everything.includes("Unused draft"),
      `Results should be under their days, latest first: ${everything}`,
    );
    check(
      bot("Editor").innerText.includes(bots.whenAsked) &&
        bot(bots.allResults).innerText.includes("1") &&
        bot(bots.allResults).ariaCurrent === "page",
      `The sidebar should say when bots work and count what is unread: ${sidebar().innerText}`,
    );

    // One bot: its own results, under its schedules.
    bot("Reporter").click();
    await waitFor(
      () => panel()?.innerText.includes("Weekdays"),
      `The bot's schedules should be listed: ${page()?.innerText}`,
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
      result("Morning digest") && !result("Shorten my post"),
      "A bot should list its own results only",
    );

    // Its name opens the form that edits it, here and in the sidebar.
    for (const name of [page().querySelector("h1"), bot("Reporter")]) {
      name.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
      await waitFor(
        () => dialog()?.innerText.includes(bots.edit),
        "Double-clicking a bot's name should edit it",
      );
      await press(messages.common.cancel);
      await waitFor(() => !dialog(), "Cancel should close the form");
    }

    // Archiving is in the row's menu, clear of the row itself.
    const row = result("Check the launch").parentElement;
    const actions = row.querySelector('[aria-haspopup="menu"]');
    check(
      actions.getBoundingClientRect().left >=
        result("Check the launch").getBoundingClientRect().right,
      "A result's menu should not cover the part that opens it",
    );
    actions.click();
    await press(messages.projects.archiveChat);
    await waitFor(
      () => !result("Check the launch"),
      "An archived result should leave the list",
    );
    useIdeStore.setState((state) => ({
      chats: state.chats.map((chat) => ({ ...chat, deletedAt: null })),
    }));

    // A new schedule has a separate prompt.
    await press(text.new);
    await waitFor(() => field(text.time), "The form should ask for a time");
    check(
      !dialog()?.innerText.includes(messages.chat.permissions),
      "Schedules should not offer a permission selector",
    );
    check(prompt().value === "", "The form should start with a blank prompt");
    await press(messages.common.cancel);
    await waitFor(() => !dialog(), "Cancel should close the dialog");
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
    await waitFor(() => !dialog(), "Creating should close the form");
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
    [...panel().querySelectorAll("li")]
      .find((item) => item.innerText.includes("Morning digest"))
      .querySelector("button")
      .click();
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
    bot(bots.allResults).click();
    await waitFor(() => result("Shorten"), "All results should come back");
    result("Morning digest").click();
    await waitFor(
      () => root().innerText.includes("because Dream wasn’t running"),
      "A late chat should say why",
    );
    await waitFor(
      () => called("seen").join() === "digest-6",
      "Opening a chat should mark it as read",
    );

    check(
      bot(bots.allResults).ariaCurrent === "page" && composer(),
      "A result should open as a chat to reply to, under the list it is from",
    );
    const sameRow = (left, right) => {
      const a = left.getBoundingClientRect();
      const b = right.getBoundingClientRect();
      const center = (rect) => rect.top + rect.height / 2;
      return (
        a.width > 0 &&
        b.width > 0 &&
        a.right <= b.left &&
        Math.abs(center(a) - center(b)) <= 4
      );
    };
    const pageButton = (label) =>
      [...page().querySelectorAll("button")].find(
        (item) => !item.closest("[inert]") && item.innerText.trim() === label,
      );
    const chatTitle = () =>
      [
        ...page().querySelectorAll('[data-chat-header-drag-handle="true"]'),
      ].find((item) => !item.closest("[inert]"));
    await waitFor(
      () => pageButton(bots.allResults) && chatTitle(),
      "Back button and chat title should appear",
    );
    check(
      sameRow(pageButton(bots.allResults), chatTitle()),
      "The back button should share the chat title row without overlapping",
    );

    // From one unread result to the next, whichever bot it is from.
    useIdeStore.setState((state) => ({
      chats: state.chats.map((chat) =>
        chat.id === "digest-5" || chat.id === "once-2"
          ? { ...chat, schedule: { ...chat.schedule, unread: true } }
          : chat.id === "digest-6"
            ? { ...chat, schedule: { ...chat.schedule, unread: false } }
            : chat,
      ),
    }));
    await waitFor(
      () => pageButton(bots.nextUnread),
      "Next unread should appear beside the chat title",
    );
    check(
      sameRow(pageButton(bots.allResults), chatTitle()) &&
        sameRow(chatTitle(), pageButton(bots.nextUnread)),
      "Back, chat title, and next unread should share one row without overlapping",
    );
    pageButton(bots.allResults).click();
    await waitFor(() => result("Shorten"), "Back should return to the results");
    await waitFor(
      () => bot(bots.allResults).innerText.includes("2"),
      "Unread results should be counted",
    );
    result("Shorten").click();
    await waitFor(
      () => pageButton(bots.allResults) && pageButton(bots.nextUnread),
      "Back and next unread should appear",
    );
    check(
      sameRow(pageButton(bots.allResults), pageButton(bots.nextUnread)),
      "Back and next unread should share one row without overlapping",
    );
    pageButton(bots.nextUnread).click();
    await waitFor(
      () => called("seen").join() === "digest-6,digest-5",
      `The latest unread result should open: ${called("seen")}`,
    );

    // Deleted, a schedule leaves its chats with the others.
    bot("Reporter").click();
    await waitFor(() => panel(), "The bot's page should open");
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
        result("Morning digest"),
      "A deleted schedule's chats should stay, among the others",
    );

    // A bot from a ready-made job: what to follow is the user's to say.
    await press(bots.new);
    const job = () => page().querySelector("textarea");
    await waitFor(
      () => job()?.value === bots.templates.briefing.job,
      "The page should start from a ready-made job",
    );
    const submit = () => page().querySelector('button[type="submit"]');
    await waitFor(() => !submit().disabled, "The bot should be ready to make");
    submit().click();
    await waitFor(
      () => page().querySelector('[role="alert"]'),
      "A job with a gap should ask for what is missing",
    );
    check(
      called("commit").length === 0 &&
        job().value.slice(job().selectionStart, job().selectionEnd) ===
          "[topics you follow]",
      "The gap should be selected, and nothing made yet",
    );
    type(job(), "Find news about sailing.");
    await waitFor(
      () => job().value === "Find news about sailing.",
      "The job should change",
    );
    submit().click();
    await waitFor(
      () => called("create").length === 2 && bot("Morning briefing"),
      `Creating should make the bot and its schedule: ${page().innerText}`,
    );
    const [
      {
        projects: [made],
      },
    ] = called("commit");
    const briefing = called("create")[1];
    check(
      made.standalone.kind === "dream.bot" &&
        made.defaultChatPrompt === "" &&
        briefing.projectId === made.id &&
        briefing.title === "Morning briefing" &&
        briefing.prompt === "Find news about sailing." &&
        briefing.spec === "0 8 * * 1-5",
      `The bot should do the job when the form says: ${JSON.stringify(briefing)}`,
    );
    await waitFor(
      () =>
        bot("Morning briefing").ariaCurrent === "page" &&
        page().innerText.includes(bots.noResults),
      "The new bot's page should open",
    );

    // One that works only when asked keeps the job as its chats' prompt.
    await press(bots.new);
    await waitFor(() => job(), "The page should open again");
    [...page().querySelectorAll("button[aria-pressed]")]
      .find((item) => item.innerText.includes(bots.templates.editor.about))
      .click();
    await waitFor(
      () =>
        job().value === bots.templates.editor.job &&
        !page().innerText.includes(text.repeats),
      "A bot that waits for the user should ask for no time",
    );
    submit().click();
    await waitFor(() => called("commit").length === 2, "It should be made");
    check(
      called("commit")[1].projects[0].defaultChatPrompt ===
        bots.templates.editor.job && called("create").length === 2,
      "It should have its job as a prompt and no schedule",
    );
  } finally {
    render(null);
    stopRuntime();
    forgetHostCapabilities();
    useSchedulesStore.setState({ byProject: {} });
    useBotsView.setState({ botId: null, creating: false });
    window.fetch = originalFetch;
    Object.assign(apiClient, originalApi);
    connectionSupervisor.set(home.status, home.error);
    useIdeStore.setState(original, true);
  }
}
