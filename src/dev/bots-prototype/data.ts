// PROTOTYPE, throwaway. Sample bots in memory; nothing is saved or run.
import {
  Binoculars,
  Bot as BotGlyph,
  type LucideIcon,
  Newspaper,
  PackageSearch,
  Pencil,
} from "lucide-react";
import { useEffect, useState } from "react";

export type When = "ask" | "daily" | "weekdays" | "weekly";

export interface Job {
  id: string;
  title: string;
  when: When;
  time: string;
  paused: boolean;
}

export interface Result {
  id: string;
  botId: string;
  job: string;
  day: string;
  time: string;
  headline: string;
  /** What changed since the job's last result. */
  since: string | null;
  items: { title: string; body: string }[];
  late: string | null;
  unread: boolean;
  running: boolean;
  replies: { from: "you" | "bot"; text: string }[];
}

export interface SampleBot {
  id: string;
  name: string;
  Icon: LucideIcon;
  color: string;
  instructions: string;
  jobs: Job[];
  /** Corrections the user asked it to keep. */
  remembers: string[];
}

export interface Draft {
  name: string;
  job: string;
  when: When;
  time: string;
}

export const WHEN_LABEL: Record<When, string> = {
  ask: "Only when I ask",
  daily: "Every day",
  weekdays: "Every weekday",
  weekly: "Every Monday",
};

export const clock = (time: string) => {
  const [hour, minute] = time.split(":").map(Number);
  return `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
};

export const describeJob = (job: Job) =>
  job.when === "ask"
    ? WHEN_LABEL.ask
    : `${WHEN_LABEL[job.when]} at ${clock(job.time)}`;

/** When a job runs next, as the sample's Friday afternoon sees it. */
export const nextRun = (job: Job) =>
  job.when === "ask" || job.paused
    ? null
    : `${job.when === "daily" ? "Tomorrow" : "Mon"} ${clock(job.time)}`;

export const nextRunOf = (bot: SampleBot) =>
  bot.jobs
    .toSorted((a, b) => runOrder(a) - runOrder(b))
    .map(nextRun)
    .find((next) => next !== null) ?? null;

/** Sorts jobs by when they run next: tomorrow's first, then Monday's. */
export const runOrder = (job: Job) =>
  (job.when === "daily" ? 0 : 10_000) + Number(job.time.replace(":", ""));

export const TEMPLATES: (Draft & {
  id: string;
  Icon: LucideIcon;
  color: string;
  blurb: string;
})[] = [
  {
    id: "briefing",
    Icon: Newspaper,
    color: "#f59e0b",
    name: "Morning briefing",
    blurb: "A short read on the topics you follow, before you start.",
    job: "Find what's new in the topics I follow and brief me in under a page. Lead with what matters most.",
    when: "weekdays",
    time: "08:00",
  },
  {
    id: "watch",
    Icon: Binoculars,
    color: "#38bdf8",
    name: "Competitor watch",
    blurb: "Checks a few sites and tells you only what changed.",
    job: "Check these companies' pricing and changelog pages. Tell me only what changed since last time.",
    when: "weekly",
    time: "09:00",
  },
  {
    id: "releases",
    Icon: PackageSearch,
    color: "#a78bfa",
    name: "Release watch",
    blurb: "Reads release notes so you know which updates matter.",
    job: "Read the release notes of the packages I depend on. Flag breaking changes and security fixes.",
    when: "daily",
    time: "07:30",
  },
  {
    id: "editor",
    Icon: Pencil,
    color: "#fb7185",
    name: "Editor",
    blurb: "Waits until you hand it something to edit.",
    job: "Edit what I paste. Keep my voice, suggest one cut and explain why.",
    when: "ask",
    time: "09:00",
  },
];

const fromTemplate = (id: string) => {
  const found = TEMPLATES.find((template) => template.id === id);
  if (!found) throw new Error(`No template ${id}`);
  const { Icon, color, job: instructions, name } = found;
  return { Icon, color, id, instructions, name };
};

const job = (title: string, when: When, time: string): Job => ({
  id: `${title}-${time}`,
  paused: false,
  time,
  title,
  when,
});

const BOTS: SampleBot[] = [
  {
    ...fromTemplate("briefing"),
    jobs: [
      job("Morning briefing", "weekdays", "08:00"),
      job("Week in review", "weekly", "16:00"),
    ],
    remembers: ["Keep it to five items.", "Skip funding news."],
  },
  {
    ...fromTemplate("watch"),
    jobs: [job("Check the sites", "weekly", "09:00")],
    remembers: [],
  },
  {
    ...fromTemplate("releases"),
    jobs: [job("Read release notes", "daily", "07:30")],
    remembers: ["Ignore patch releases unless they fix security."],
  },
  {
    ...fromTemplate("editor"),
    jobs: [job("Edit what I paste", "ask", "09:00")],
    remembers: ["Use British spelling."],
  },
];

const result = (
  fields: Pick<Result, "id" | "botId" | "job" | "day" | "time" | "headline"> &
    Partial<Result>,
): Result => ({
  items: [],
  late: null,
  replies: [],
  running: false,
  since: null,
  unread: false,
  ...fields,
});

// Companies and packages below are made up. Newest first.
const RESULTS: Result[] = [
  result({
    id: "brief-3",
    botId: "briefing",
    job: "Morning briefing",
    day: "Today",
    time: "10:42",
    late: "Due at 8:00 AM. Dream was closed.",
    unread: true,
    headline:
      "Two standards drafts moved, and the accessibility deadline is real",
    since:
      "The accessibility deadline was a proposal on Wednesday. It is now confirmed.",
    items: [
      {
        title: "Accessibility rules now have a date",
        body: "The confirmed text gives small publishers until June. Your docs site is missing captions on four videos.",
      },
      {
        title: "Local-first sync draft reaches last call",
        body: "The conflict rules you flagged last month were rewritten. Comments close in two weeks.",
      },
      {
        title: "A long read worth your time",
        body: "How one small team cut its build from eleven minutes to two, with the dead ends left in.",
      },
    ],
  }),
  result({
    id: "release-3",
    botId: "releases",
    job: "Read release notes",
    day: "Today",
    time: "07:31",
    unread: true,
    headline: "One breaking change to plan for, nothing urgent",
    since: "Nothing from yesterday's list has been patched yet.",
    items: [
      {
        title: "paperkit 5.0 drops the old export API",
        body: "You call exportSync in two places. The replacement is async, so allow about an hour.",
      },
      {
        title: "tinyqueue 3.2 is safe to take",
        body: "Bug fixes only. No changes to anything you use.",
      },
    ],
  }),
  result({
    id: "editor-1",
    botId: "editor",
    job: "Edit what I paste",
    day: "Yesterday",
    time: "15:10",
    headline: "Launch note, first pass",
    items: [
      {
        title: "Cut the second paragraph",
        body: "It repeats the headline. Without it, the reader reaches the example four lines sooner.",
      },
    ],
  }),
  result({
    id: "brief-2",
    botId: "briefing",
    job: "Morning briefing",
    day: "Yesterday",
    time: "08:02",
    headline: "Quiet day: one new draft and a conference schedule",
    since: "No movement on the two drafts you follow.",
    items: [
      {
        title: "Conference schedule is out",
        body: "Three talks match your topics. All are on the second day.",
      },
    ],
  }),
  result({
    id: "watch-2",
    botId: "watch",
    job: "Check the sites",
    day: "Monday",
    time: "09:04",
    headline: "Plotline raised its team price; Tallyo shipped exports",
    since: "Plotline's team plan went from $12 to $15 per person.",
    items: [
      {
        title: "Plotline: team plan is $15",
        body: "The free plan is unchanged. Existing customers keep the old price until March.",
      },
      {
        title: "Tallyo: CSV and PDF exports",
        body: "On every paid plan. You have had this since spring.",
      },
    ],
  }),
  result({
    id: "watch-1",
    botId: "watch",
    job: "Check the sites",
    day: "Dec 21",
    time: "09:03",
    headline: "No changes on any of the four sites",
  }),
];

export function useBots(empty: boolean) {
  const [bots, setBots] = useState(empty ? [] : BOTS);
  const [results, setResults] = useState(empty ? [] : RESULTS);

  const change = (id: string, next: (result: Result) => Result) =>
    setResults((all) =>
      all.map((item) => (item.id === id ? next(item) : item)),
    );
  const changeBot = (id: string, next: (bot: SampleBot) => SampleBot) =>
    setBots((all) => all.map((bot) => (bot.id === id ? next(bot) : bot)));

  /** Pretends to work for a moment, then leaves a result. */
  const run = (bot: Pick<SampleBot, "id" | "jobs">, asked?: string) => {
    const id = `run-${Date.now()}`;
    setResults((all) => [
      result({
        id,
        botId: bot.id,
        job: bot.jobs[0].title,
        day: "Today",
        time: "16:30",
        headline: asked ?? "Working on it",
        running: true,
      }),
      ...all,
    ]);
    setTimeout(
      () =>
        change(id, (item) => ({
          ...item,
          headline: asked ?? "Sample result: this is where its report goes",
          items: [
            {
              title: "First finding",
              body: "A prototype has no agent behind it, so this text is the same every time.",
            },
          ],
          running: false,
          unread: true,
        })),
      2500,
    );
    return id;
  };

  return {
    bots,
    results,
    run,
    unreadOf: (botId: string) =>
      results.some((item) => item.botId === botId && item.unread),
    runningOf: (botId: string) =>
      results.some((item) => item.botId === botId && item.running),
    markRead: (id: string) =>
      change(id, (item) => ({ ...item, unread: false })),
    reply: (item: Result, text: string, remember: boolean) => {
      change(item.id, (current) => ({
        ...current,
        replies: [
          ...current.replies,
          { from: "you", text },
          {
            from: "bot",
            text: remember
              ? "Done, and I'll do it that way from now on."
              : "Here is a closer look. (Sample reply.)",
          },
        ],
      }));
      if (remember)
        changeBot(item.botId, (bot) => ({
          ...bot,
          remembers: [...bot.remembers, text],
        }));
    },
    forget: (botId: string, text: string) =>
      changeBot(botId, (bot) => ({
        ...bot,
        remembers: bot.remembers.filter((kept) => kept !== text),
      })),
    togglePause: (botId: string, jobId: string) =>
      changeBot(botId, (bot) => ({
        ...bot,
        jobs: bot.jobs.map((item) =>
          item.id === jobId ? { ...item, paused: !item.paused } : item,
        ),
      })),
    create: (draft: Draft) => {
      const look = TEMPLATES.find(({ name }) => name === draft.name);
      const bot: SampleBot = {
        id: `bot-${Date.now()}`,
        name: draft.name.trim() || "New bot",
        Icon: look?.Icon ?? BotGlyph,
        color: look?.color ?? "#4ade80",
        instructions: draft.job,
        jobs: [job(draft.name.trim() || "New job", draft.when, draft.time)],
        remembers: [],
      };
      setBots((all) => [...all, bot]);
      return bot;
    },
  };
}

export type Bots = ReturnType<typeof useBots>;

/** A result on screen for a moment counts as read. */
export function useReads(bots: Bots, shown: Result | undefined) {
  const unread = shown?.unread ? shown.id : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: markRead is stable enough here
  useEffect(() => {
    if (!unread) return;
    const timer = setTimeout(() => bots.markRead(unread), 1500);
    return () => clearTimeout(timer);
  }, [unread]);
}
