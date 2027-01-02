// PROTOTYPE, throwaway. A: each bot is a page that opens on its latest report.
import { Ellipsis, Play, Plus } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StatusDot } from "@/components/ui/status-dot";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { clock, type Draft, nextRunOf, TEMPLATES, useReads } from "./data";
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

function CreateBotDialog({
  onClose,
  onCreate,
  start,
}: {
  onClose: () => void;
  onCreate: (draft: Draft) => void;
  start: Draft;
}) {
  const [draft, setDraft] = useState(start);
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="sm:max-w-lg">
        <form
          className="space-y-5"
          onSubmit={(event) => {
            event.preventDefault();
            onCreate(draft);
          }}
        >
          <DialogHeader>
            <DialogTitle>New bot</DialogTitle>
            <DialogDescription>
              Give it a job. It does the work and leaves you the result.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="a-job">What should it do?</Label>
            <Textarea
              autoFocus
              className="min-h-28"
              id="a-job"
              onChange={(event) =>
                setDraft({ ...draft, job: event.target.value })
              }
              placeholder="Every morning, find what's new in the topics I follow and brief me in under a page."
              value={draft.job}
            />
          </div>
          <div className="space-y-2">
            <Label>When?</Label>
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
          <div className="space-y-2">
            <Label htmlFor="a-name">Name</Label>
            <Input
              id="a-name"
              onChange={(event) =>
                setDraft({ ...draft, name: event.target.value })
              }
              placeholder="Morning briefing"
              value={draft.name}
            />
          </div>
          <CreateSummary draft={draft} />
          <DialogFooter>
            <Button onClick={onClose} type="button" variant="outline">
              Cancel
            </Button>
            <Button disabled={!draft.job.trim()} type="submit">
              Create bot
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function VariantA({ bots, creating, setCreating }: VariantProps) {
  const [botId, setBotId] = useState(bots.bots[0]?.id);
  const [resultId, setResultId] = useState<string>();
  const [text, setText] = useState("");
  const [setup, setSetup] = useState(false);
  const [start, setStart] = useState(BLANK);
  const bot = bots.bots.find(({ id }) => id === botId) ?? bots.bots[0];
  const results = bots.results.filter((item) => item.botId === bot?.id);
  const shown = results.find(({ id }) => id === resultId) ?? results[0];
  useReads(bots, shown);
  const scheduled = bot ? nextRunOf(bot) : null;

  const showResult = (id: string | undefined) => {
    setResultId(id);
    setText("");
    if (id) bots.markRead(id);
  };

  const create = creating ? (
    <CreateBotDialog
      onClose={() => {
        setCreating(false);
        setStart(BLANK);
      }}
      onCreate={(draft) => {
        setBotId(bots.create(draft).id);
        setCreating(false);
        setStart(BLANK);
      }}
      start={start}
    />
  ) : null;

  if (!bot)
    return (
      <div className="flex h-full flex-col items-center justify-center gap-8 p-8">
        <div className="max-w-md space-y-2 text-center">
          <PageTitle>Give a job to a bot</PageTitle>
          <p className="text-muted-foreground">
            It works on a schedule and leaves you the result to read. Start from
            one of these, or write your own.
          </p>
        </div>
        <ul className="w-full max-w-lg divide-y border-y">
          {TEMPLATES.map((template) => (
            <li key={template.id}>
              <button
                className="flex w-full items-center gap-3 px-2 py-3 text-left hover:bg-muted"
                onClick={() => {
                  setStart(template);
                  setCreating(true);
                }}
                type="button"
              >
                <BotMark bot={template} className="size-5" />
                <span>
                  <span className="block font-medium text-sm">
                    {template.name}
                  </span>
                  <span className="block text-muted-foreground text-sm">
                    {template.blurb}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
        <Button onClick={() => setCreating(true)} variant="outline">
          <Plus /> Write your own
        </Button>
        {create}
      </div>
    );

  return (
    <div className="flex h-full">
      <aside className="flex w-72 shrink-0 flex-col border-e">
        <div className="p-2">
          <Button
            className="w-full justify-start gap-2 px-2 text-muted-foreground"
            onClick={() => setCreating(true)}
            variant="ghost"
          >
            <Plus /> New bot
          </Button>
        </div>
        <nav aria-label="Bots" className="space-y-0.5 px-2">
          {bots.bots.map((item) => (
            <button
              aria-current={item.id === bot.id ? "page" : undefined}
              className={cn(
                "flex w-full items-center gap-3 rounded-md px-2 py-2 text-left",
                item.id === bot.id
                  ? "bg-surface-200 dark:bg-surface-800"
                  : "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
              )}
              key={item.id}
              onClick={() => {
                setBotId(item.id);
                showResult(
                  bots.results.find(({ botId }) => botId === item.id)?.id,
                );
              }}
              type="button"
            >
              <BotMark bot={item} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm">{item.name}</span>
                <span className="block truncate text-muted-foreground text-xs">
                  {bots.runningOf(item.id)
                    ? "Working now"
                    : nextRunOf(item)
                      ? `Next: ${nextRunOf(item)}`
                      : "When you ask"}
                </span>
              </span>
              <BotState bot={item} bots={bots} />
            </button>
          ))}
        </nav>
      </aside>

      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b px-6 py-2.5">
          <span className="min-w-0 flex-1 truncate text-muted-foreground text-sm">
            <span className="font-medium text-foreground">{bot.name}</span>
            {scheduled ? ` · Next: ${scheduled}` : " · Works when you ask"}
          </span>
          <Button
            disabled={bots.runningOf(bot.id)}
            onClick={() => showResult(bots.run(bot))}
            size="sm"
            variant="outline"
          >
            <Play /> Run now
          </Button>
          <Button
            aria-label="Setup"
            onClick={() => setSetup(true)}
            size="icon-sm"
            title="Setup"
            variant="ghost"
          >
            <Ellipsis />
          </Button>
        </header>
        <ScrollArea className="min-h-0 flex-1">
          <article className="mx-auto max-w-2xl px-6 py-10">
            {shown ? (
              <>
                <p className="mb-2 text-muted-foreground text-sm">
                  {shown.job} · {shown.day}, {clock(shown.time)}
                  {shown.late ? ` · ${shown.late}` : ""}
                </p>
                <div className="mb-6">
                  <PageTitle>{shown.headline}</PageTitle>
                </div>
                <ResultBody onAsk={setText} result={shown} />
              </>
            ) : (
              <div className="space-y-2">
                <PageTitle>No results yet</PageTitle>
                <p className="text-muted-foreground">
                  {scheduled
                    ? `First one: ${scheduled}. Run it now to see what you'll get.`
                    : "Send it something below to get started."}
                </p>
              </div>
            )}
            {results.length > 1 ? (
              <section className="mt-12 border-t pt-5">
                <h2 className="mb-2 font-medium text-sm">All results</h2>
                {results.map((item) => (
                  <button
                    aria-current={item.id === shown?.id ? "true" : undefined}
                    className="-mx-2 flex w-[calc(100%+1rem)] items-baseline gap-4 rounded-md px-2 py-1.5 text-left text-sm hover:bg-muted aria-[current]:font-medium"
                    key={item.id}
                    onClick={() => showResult(item.id)}
                    type="button"
                  >
                    <span className="w-20 shrink-0 text-muted-foreground">
                      {item.day}
                    </span>
                    <span className="min-w-0 flex-1 truncate">
                      {item.headline}
                    </span>
                    {item.unread ? <StatusDot color="green" /> : null}
                  </button>
                ))}
              </section>
            ) : null}
          </article>
        </ScrollArea>
        <div className="mx-auto w-full max-w-2xl px-6 pb-16">
          <ReplyBox
            bot={bot}
            onSend={(message, remember) =>
              shown
                ? bots.reply(shown, message, remember)
                : showResult(bots.run(bot, message))
            }
            setText={setText}
            text={text}
          />
        </div>
      </main>
      {setup ? (
        <SetupDialog bot={bot} bots={bots} onClose={() => setSetup(false)} />
      ) : null}
      {create}
    </div>
  );
}
