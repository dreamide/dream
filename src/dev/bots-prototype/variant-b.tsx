// PROTOTYPE, throwaway. B: an inbox. Results from every bot arrive in one list.
import { ArrowLeft, Inbox, Play, Plus, Settings2 } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StatusDot } from "@/components/ui/status-dot";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  clock,
  type Draft,
  describeJob,
  nextRunOf,
  TEMPLATES,
  useReads,
} from "./data";
import {
  BLANK,
  BotMark,
  BotState,
  CreateSummary,
  PageTitle,
  ReplyBox,
  ResultBody,
  SetupDialog,
  TimePick,
  type VariantProps,
  WhenSelect,
} from "./shared";

/** A full page: pick a ready-made job on the left, adjust it on the right. */
function CreatePage({
  onBack,
  onCreate,
}: {
  onBack: (() => void) | null;
  onCreate: (draft: Draft) => void;
}) {
  const [picked, setPicked] = useState<string | null>(TEMPLATES[0].id);
  const [draft, setDraft] = useState<Draft>(TEMPLATES[0]);
  const pick = (id: string | null, next: Draft) => {
    setPicked(id);
    setDraft(next);
  };
  const row = (selected: boolean) =>
    cn(
      "flex w-full items-start gap-3 rounded-md px-3 py-2.5 text-left",
      selected ? "bg-surface-200 dark:bg-surface-800" : "hover:bg-muted",
    );
  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-4xl px-8 py-10">
        {onBack ? (
          <Button
            className="-ms-2.5 mb-4 text-muted-foreground"
            onClick={onBack}
            size="sm"
            variant="ghost"
          >
            <ArrowLeft /> Results
          </Button>
        ) : null}
        <PageTitle>What should your bot do?</PageTitle>
        <p className="mt-1 mb-8 text-muted-foreground">
          Bots work on a schedule. Their results arrive here for you to read.
        </p>
        <div className="grid gap-10 md:grid-cols-[18rem_1fr]">
          <div className="space-y-1">
            {TEMPLATES.map((template) => (
              <button
                aria-pressed={picked === template.id}
                className={row(picked === template.id)}
                key={template.id}
                onClick={() => pick(template.id, template)}
                type="button"
              >
                <BotMark bot={template} className="mt-0.5 size-4" />
                <span>
                  <span className="block font-medium text-sm">
                    {template.name}
                  </span>
                  <span className="block text-muted-foreground text-xs leading-5">
                    {template.blurb}
                  </span>
                </span>
              </button>
            ))}
            <button
              aria-pressed={picked === null}
              className={row(picked === null)}
              onClick={() => pick(null, BLANK)}
              type="button"
            >
              <Plus className="mt-0.5 size-4 text-muted-foreground" />
              <span className="font-medium text-sm">Something else</span>
            </button>
          </div>
          <form
            className="space-y-5"
            onSubmit={(event) => {
              event.preventDefault();
              onCreate(draft);
            }}
          >
            <div className="space-y-2">
              <Label htmlFor="b-name">Name</Label>
              <Input
                id="b-name"
                onChange={(event) =>
                  setDraft({ ...draft, name: event.target.value })
                }
                value={draft.name}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="b-job">Its job</Label>
              <Textarea
                className="min-h-36"
                id="b-job"
                onChange={(event) =>
                  setDraft({ ...draft, job: event.target.value })
                }
                value={draft.job}
              />
            </div>
            <div className="space-y-2">
              <Label>Works</Label>
              <div className="grid grid-cols-2 gap-3">
                <WhenSelect
                  className="w-full"
                  onChange={(when) => setDraft({ ...draft, when })}
                  value={draft.when}
                />
                {draft.when === "ask" ? null : (
                  <TimePick draft={draft} onChange={setDraft} />
                )}
              </div>
            </div>
            <CreateSummary draft={draft} />
            <Button disabled={!draft.job.trim()} type="submit">
              Create bot
            </Button>
          </form>
        </div>
      </div>
    </ScrollArea>
  );
}

export function VariantB({ bots, creating, setCreating }: VariantProps) {
  const [filter, setFilter] = useState<string | null>(null);
  const [resultId, setResultId] = useState(bots.results[0]?.id);
  const [text, setText] = useState("");
  const [setup, setSetup] = useState(false);

  const list = bots.results.filter((item) => !filter || item.botId === filter);
  const shown = list.find(({ id }) => id === resultId) ?? list[0];
  useReads(bots, shown);

  if (creating || bots.bots.length === 0)
    return (
      <CreatePage
        onBack={bots.bots.length ? () => setCreating(false) : null}
        onCreate={(draft) => {
          setFilter(bots.create(draft).id);
          setCreating(false);
        }}
      />
    );

  const filtered = bots.bots.find(({ id }) => id === filter);
  const author = bots.bots.find(({ id }) => id === shown?.botId);
  const unread = bots.results.filter((item) => item.unread).length;
  const nav = (selected: boolean) =>
    cn(
      "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left text-sm",
      selected
        ? "bg-surface-200 dark:bg-surface-800"
        : "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
    );
  const open = (id: string) => {
    setResultId(id);
    setText("");
    bots.markRead(id);
  };

  return (
    <div className="flex h-full">
      <nav
        aria-label="Bots"
        className="flex w-52 shrink-0 flex-col gap-0.5 border-e p-2"
      >
        <button
          aria-current={filter === null ? "page" : undefined}
          className={nav(filter === null)}
          onClick={() => setFilter(null)}
          type="button"
        >
          <Inbox className="size-4 text-muted-foreground" />
          <span className="flex-1">All results</span>
          {unread ? (
            <span className="text-muted-foreground text-xs tabular-nums">
              {unread}
            </span>
          ) : null}
        </button>
        <div className="my-1.5 border-t" />
        {bots.bots.map((bot) => (
          <button
            aria-current={filter === bot.id ? "page" : undefined}
            className={nav(filter === bot.id)}
            key={bot.id}
            onClick={() => setFilter(bot.id)}
            type="button"
          >
            <BotMark bot={bot} />
            <span className="min-w-0 flex-1 truncate">{bot.name}</span>
            <BotState bot={bot} bots={bots} />
          </button>
        ))}
        <button
          className={cn(nav(false), "text-muted-foreground")}
          onClick={() => setCreating(true)}
          type="button"
        >
          <Plus className="size-4" /> New bot
        </button>
      </nav>

      <section
        aria-label="Results"
        className="flex w-80 shrink-0 flex-col border-e"
      >
        {filtered ? (
          <div className="space-y-2 border-b p-3 text-sm">
            {filtered.jobs.map((job) => (
              <p className="text-muted-foreground" key={job.id}>
                <span className="text-foreground">{job.title}</span>
                <br />
                {describeJob(job)}
                {job.paused ? " · Paused" : ""}
              </p>
            ))}
            <div className="flex gap-2">
              <Button
                disabled={bots.runningOf(filtered.id)}
                onClick={() => open(bots.run(filtered))}
                size="sm"
                variant="outline"
              >
                <Play /> Run now
              </Button>
              <Button onClick={() => setSetup(true)} size="sm" variant="ghost">
                <Settings2 /> Setup
              </Button>
            </div>
          </div>
        ) : null}
        <ScrollArea className="min-h-0 flex-1">
          {list.length === 0 ? (
            <p className="p-4 text-muted-foreground text-sm">
              {filtered && nextRunOf(filtered)
                ? `First result: ${nextRunOf(filtered)}`
                : "Nothing yet."}
            </p>
          ) : null}
          {list.map((item) => {
            const bot = bots.bots.find(({ id }) => id === item.botId);
            return (
              <button
                aria-current={item.id === shown?.id ? "true" : undefined}
                className={cn(
                  "block w-full border-b px-4 py-3 text-left",
                  item.id === shown?.id
                    ? "bg-surface-200 dark:bg-surface-800"
                    : "hover:bg-muted",
                )}
                key={item.id}
                onClick={() => open(item.id)}
                type="button"
              >
                <span className="mb-1 flex items-center gap-2 text-muted-foreground text-xs">
                  {bot ? <BotMark bot={bot} className="size-3.5" /> : null}
                  <span className="min-w-0 flex-1 truncate">{bot?.name}</span>
                  {item.day === "Today" ? clock(item.time) : item.day}
                  {item.unread ? <StatusDot color="green" /> : null}
                </span>
                <span
                  className={cn(
                    "line-clamp-2 text-sm leading-5",
                    item.unread && "font-semibold",
                  )}
                >
                  {item.headline}
                </span>
              </button>
            );
          })}
        </ScrollArea>
      </section>

      <main className="flex min-w-0 flex-1 flex-col">
        {shown && author ? (
          <>
            <ScrollArea className="min-h-0 flex-1">
              <article className="mx-auto max-w-2xl px-8 py-8">
                <p className="mb-2 text-muted-foreground text-sm">
                  {author.name} · {shown.day}, {clock(shown.time)}
                  {shown.late ? ` · ${shown.late}` : ""}
                </p>
                <div className="mb-6">
                  <PageTitle>{shown.headline}</PageTitle>
                </div>
                <ResultBody onAsk={setText} result={shown} />
              </article>
            </ScrollArea>
            <div className="mx-auto w-full max-w-2xl px-8 pb-16">
              <ReplyBox
                bot={author}
                onSend={(message, remember) =>
                  bots.reply(shown, message, remember)
                }
                setText={setText}
                text={text}
              />
            </div>
          </>
        ) : null}
      </main>
      {setup && filtered ? (
        <SetupDialog
          bot={filtered}
          bots={bots}
          onClose={() => setSetup(false)}
        />
      ) : null}
    </div>
  );
}
