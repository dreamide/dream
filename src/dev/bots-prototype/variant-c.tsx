// PROTOTYPE, throwaway. C: the day. One timeline of what bots did and will do.
import { ChevronDown, Play } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StatusDot } from "@/components/ui/status-dot";
import { cn } from "@/lib/utils";
import { clock, type Draft, nextRun, runOrder, TEMPLATES } from "./data";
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

/** Creating is finishing a sentence, in place at the top of the timeline. */
function CreateSentence({
  onCancel,
  onCreate,
}: {
  onCancel: (() => void) | null;
  onCreate: (draft: Draft) => void;
}) {
  const [draft, setDraft] = useState<Draft>(BLANK);
  return (
    <form
      className="rounded-xl border p-5"
      onSubmit={(event) => {
        event.preventDefault();
        onCreate({
          ...draft,
          name: draft.name || draft.job.split(/\s+/).slice(0, 3).join(" "),
        });
      }}
    >
      <div className="flex flex-wrap items-center gap-2.5 text-lg">
        <WhenSelect
          onChange={(when) => setDraft({ ...draft, when })}
          value={draft.when}
        />
        {draft.when === "ask" ? null : (
          <>
            at
            <div className="w-36">
              <TimePick draft={draft} onChange={setDraft} />
            </div>
          </>
        )}
        , a bot should
      </div>
      <textarea
        aria-label="What the bot should do"
        className="mt-3 min-h-24 w-full resize-none border-b bg-transparent pb-2 text-lg leading-7 outline-none placeholder:text-muted-foreground focus:border-ring"
        onChange={(event) =>
          setDraft({ ...draft, job: event.target.value, name: "" })
        }
        placeholder="find what's new in the topics I follow and brief me in under a page."
        value={draft.job}
      />
      <div className="mt-3 flex flex-wrap gap-1.5">
        {TEMPLATES.map((template) => (
          <Button
            key={template.id}
            onClick={() => setDraft(template)}
            size="sm"
            type="button"
            variant="outline"
          >
            <BotMark bot={template} /> {template.name}
          </Button>
        ))}
      </div>
      <div className="mt-5 flex items-end gap-2">
        <div className="flex-1 pe-6">
          <CreateSummary draft={draft} />
        </div>
        {onCancel ? (
          <Button onClick={onCancel} type="button" variant="ghost">
            Cancel
          </Button>
        ) : null}
        <Button disabled={!draft.job.trim()} type="submit">
          Create bot
        </Button>
      </div>
    </form>
  );
}

export function VariantC({ bots, creating, setCreating }: VariantProps) {
  const [openId, setOpenId] = useState<string | null>(null);
  const [only, setOnly] = useState<string | null>(null);
  const [setup, setSetup] = useState(false);
  const [text, setText] = useState("");
  const empty = bots.bots.length === 0;
  const chosen = bots.bots.find(({ id }) => id === only);
  const shownBots = chosen ? [chosen] : bots.bots;
  const upcoming = shownBots
    .flatMap((bot) =>
      bot.jobs.flatMap((job) => {
        const next = nextRun(job);
        return next ? [{ bot, job, next }] : [];
      }),
    )
    .sort((a, b) => runOrder(a.job) - runOrder(b.job));
  const results = bots.results.filter((item) => !only || item.botId === only);
  const days = [...new Set(results.map(({ day }) => day))];
  const toggle = (id: string) => {
    setOpenId(openId === id ? null : id);
    setText("");
    bots.markRead(id);
  };

  return (
    <ScrollArea className="h-full">
      <div className="mx-auto max-w-3xl px-8 pt-10 pb-28">
        <div className="mb-6 flex items-end justify-between">
          <div>
            <PageTitle>
              {empty ? "Put a bot to work" : "Friday, January 1"}
            </PageTitle>
            {empty ? (
              <p className="mt-1 text-muted-foreground">
                Say what you want done and when. Results show up on this page.
              </p>
            ) : null}
          </div>
          {empty || creating ? null : (
            <Button onClick={() => setCreating(true)}>New bot</Button>
          )}
        </div>

        {creating || empty ? (
          <div className="mb-10">
            <CreateSentence
              onCancel={empty ? null : () => setCreating(false)}
              onCreate={(draft) => {
                bots.create(draft);
                setCreating(false);
              }}
            />
          </div>
        ) : null}

        {empty ? null : (
          <>
            <div className="mb-8 flex flex-wrap items-center gap-1.5">
              {bots.bots.map((bot) => (
                <Button
                  aria-pressed={only === bot.id}
                  className={cn(only === bot.id && "bg-muted")}
                  key={bot.id}
                  onClick={() => setOnly(only === bot.id ? null : bot.id)}
                  size="sm"
                  variant="outline"
                >
                  <BotMark bot={bot} /> {bot.name}
                  <BotState bot={bot} bots={bots} />
                </Button>
              ))}
              {chosen ? (
                <span className="ms-auto flex gap-1">
                  <Button
                    disabled={bots.runningOf(chosen.id)}
                    onClick={() => setOpenId(bots.run(chosen))}
                    size="sm"
                    variant="ghost"
                  >
                    <Play /> Run now
                  </Button>
                  <Button
                    onClick={() => setSetup(true)}
                    size="sm"
                    variant="ghost"
                  >
                    Setup
                  </Button>
                </span>
              ) : null}
            </div>

            {upcoming.length ? (
              <section className="mb-8">
                <h2 className="mb-1 font-medium text-sm">Coming up</h2>
                {upcoming.map(({ bot, job, next }) => (
                  <div
                    className="flex items-center gap-4 py-1.5 text-muted-foreground text-sm"
                    key={`${bot.id}-${job.id}`}
                  >
                    <span className="w-36 shrink-0 tabular-nums">{next}</span>
                    <BotMark bot={bot} />
                    <span className="truncate">{job.title}</span>
                  </div>
                ))}
              </section>
            ) : null}

            {days.map((day) => (
              <section className="mb-8" key={day}>
                <h2 className="mb-1 border-b pb-2 font-medium text-sm">
                  {day}
                </h2>
                {results
                  .filter((item) => item.day === day)
                  .map((item) => {
                    const bot = bots.bots.find(({ id }) => id === item.botId);
                    if (!bot) return null;
                    const open = openId === item.id;
                    return (
                      <div className="border-b" key={item.id}>
                        <button
                          aria-expanded={open}
                          className="flex w-full items-start gap-4 py-3 text-left hover:bg-muted/50"
                          onClick={() => toggle(item.id)}
                          type="button"
                        >
                          <span className="w-20 shrink-0 pt-px text-muted-foreground text-sm tabular-nums">
                            {clock(item.time)}
                          </span>
                          <BotMark bot={bot} className="mt-0.5 size-4" />
                          <span className="min-w-0 flex-1">
                            <span
                              className={cn(
                                "block text-[15px] leading-5",
                                item.unread && "font-semibold",
                              )}
                            >
                              {item.headline}
                            </span>
                            <span className="text-muted-foreground text-xs">
                              {bot.name}
                              {item.late ? ` · ${item.late}` : ""}
                            </span>
                          </span>
                          {item.unread ? (
                            <StatusDot className="mt-1.5" color="green" />
                          ) : null}
                          <ChevronDown
                            className={cn(
                              "mt-0.5 size-4 text-muted-foreground",
                              open && "rotate-180",
                            )}
                          />
                        </button>
                        {open ? (
                          <div className="space-y-5 ps-32 pt-2 pb-6">
                            <ResultBody onAsk={setText} result={item} />
                            {item.running ? null : (
                              <ReplyBox
                                bot={bot}
                                onSend={(message, remember) =>
                                  bots.reply(item, message, remember)
                                }
                                setText={setText}
                                text={text}
                              />
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
              </section>
            ))}
          </>
        )}
      </div>
      {setup && chosen ? (
        <SetupDialog bot={chosen} bots={bots} onClose={() => setSetup(false)} />
      ) : null}
    </ScrollArea>
  );
}
