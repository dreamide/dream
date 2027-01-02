// PROTOTYPE, throwaway. Pieces every variant uses; layouts are each variant's.
import { ArrowUp, Clock, Pause, Play, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import { ScheduleTimePicker } from "@/components/ide/bots/schedule-time-picker";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { StatusDot } from "@/components/ui/status-dot";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  type Bots,
  type Draft,
  describeJob,
  nextRun,
  type Result,
  type SampleBot,
  WHEN_LABEL,
  type When,
} from "./data";

export interface VariantProps {
  bots: Bots;
  creating: boolean;
  setCreating: (creating: boolean) => void;
}

export const BotMark = ({
  bot,
  className = "size-4",
}: {
  bot: Pick<SampleBot, "Icon" | "color">;
  className?: string;
}) => (
  <bot.Icon
    aria-hidden
    className={cn("shrink-0", className)}
    style={{ color: bot.color }}
  />
);

export const BotState = ({ bot, bots }: { bot: SampleBot; bots: Bots }) =>
  bots.runningOf(bot.id) ? (
    <Spinner className="size-3.5 shrink-0" />
  ) : bots.unreadOf(bot.id) ? (
    <StatusDot aria-label="New result" color="green" />
  ) : null;

/** What a run left, as something to read rather than a transcript. */
export function ResultBody({
  onAsk,
  result,
}: {
  onAsk: (text: string) => void;
  result: Result;
}) {
  if (result.running)
    return (
      <p className="flex items-center gap-2 text-muted-foreground text-sm">
        <Spinner className="size-4" /> Working. You can leave this page.
      </p>
    );
  return (
    <div className="space-y-5">
      {result.since ? (
        <div className="rounded-md bg-muted px-3.5 py-3 text-sm">
          <p className="mb-0.5 font-medium">Since last time</p>
          <p className="text-muted-foreground">{result.since}</p>
        </div>
      ) : null}
      {result.items.map((item) => (
        <section key={item.title}>
          <h3 className="font-medium text-[15px]">{item.title}</h3>
          <p className="mt-1 text-[15px] text-muted-foreground leading-6">
            {item.body}
          </p>
          <Button
            className="mt-1 h-auto px-0 text-xs"
            onClick={() => onAsk(`Tell me more about "${item.title}"`)}
            size="sm"
            variant="link"
          >
            Dig into this
          </Button>
        </section>
      ))}
      {result.replies.map((reply, index) => (
        <p
          className={cn(
            "text-sm",
            reply.from === "you"
              ? "ms-auto w-fit max-w-[80%] rounded-lg bg-muted px-3 py-2"
              : "leading-6",
          )}
          // biome-ignore lint/suspicious/noArrayIndexKey: replies only append
          key={index}
        >
          {reply.text}
        </p>
      ))}
    </div>
  );
}

export function ReplyBox({
  bot,
  onSend,
  text,
  setText,
}: {
  bot: SampleBot;
  onSend: (text: string, remember: boolean) => void;
  text: string;
  setText: (text: string) => void;
}) {
  const [remember, setRemember] = useState(false);
  const send = () => {
    if (!text.trim()) return;
    onSend(text.trim(), remember);
    setText("");
    setRemember(false);
  };
  return (
    <div className="rounded-lg border bg-background p-2 focus-within:border-ring">
      <Textarea
        aria-label={`Reply to ${bot.name}`}
        className="min-h-10 resize-none border-0 bg-transparent px-1.5 py-1 shadow-none focus-visible:ring-0 dark:bg-transparent"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            send();
          }
        }}
        placeholder={`Reply to ${bot.name}`}
        value={text}
      />
      <div className="flex items-center justify-between ps-1.5">
        {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch is inside */}
        <label className="flex items-center gap-2 text-muted-foreground text-xs">
          <Switch checked={remember} onCheckedChange={setRemember} size="sm" />
          Do this every time
        </label>
        <Button
          aria-label="Send"
          disabled={!text.trim()}
          onClick={send}
          size="icon-sm"
        >
          <ArrowUp />
        </Button>
      </div>
    </div>
  );
}

/** A bot's jobs, and the corrections it keeps, where they can be taken back. */
export function SetupDialog({
  bot,
  bots,
  onClose,
}: {
  bot: SampleBot;
  bots: Bots;
  onClose: () => void;
}) {
  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <BotMark bot={bot} /> {bot.name}
          </DialogTitle>
        </DialogHeader>
        <section className="space-y-1.5">
          <h3 className="font-medium text-sm">What it does</h3>
          <p className="text-muted-foreground text-sm">{bot.instructions}</p>
        </section>
        <section className="space-y-1.5">
          <h3 className="font-medium text-sm">When it works</h3>
          {bot.jobs.map((job) => (
            <div className="flex items-center gap-2 text-sm" key={job.id}>
              <Clock className="size-4 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">
                {job.title}
                <span className="text-muted-foreground">
                  {" · "}
                  {describeJob(job)}
                  {job.paused ? " · Paused" : ""}
                </span>
              </span>
              {job.when === "ask" ? null : (
                <Button
                  onClick={() => bots.togglePause(bot.id, job.id)}
                  size="sm"
                  variant="ghost"
                >
                  {job.paused ? <Play /> : <Pause />}
                  {job.paused ? "Resume" : "Pause"}
                </Button>
              )}
            </div>
          ))}
        </section>
        <section className="space-y-1.5">
          <h3 className="font-medium text-sm">What you've told it</h3>
          {bot.remembers.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              Nothing yet. Reply to a result and turn on “Do this every time”.
            </p>
          ) : (
            bot.remembers.map((text) => (
              <div
                className="flex items-center gap-2 text-muted-foreground text-sm"
                key={text}
              >
                <span className="min-w-0 flex-1">{text}</span>
                <Button
                  aria-label={`Forget “${text}”`}
                  onClick={() => bots.forget(bot.id, text)}
                  size="icon-sm"
                  variant="ghost"
                >
                  <X />
                </Button>
              </div>
            ))
          )}
        </section>
      </DialogContent>
    </Dialog>
  );
}

const WHENS = Object.keys(WHEN_LABEL) as When[];

export const WhenSelect = ({
  className,
  onChange,
  scheduledOnly = false,
  value,
}: {
  className?: string;
  onChange: (when: When) => void;
  scheduledOnly?: boolean;
  value: When;
}) => (
  <Select onValueChange={(when) => onChange(when as When)} value={value}>
    <SelectTrigger aria-label="Repeats" className={className}>
      {WHEN_LABEL[value]}
    </SelectTrigger>
    <SelectContent alignItemWithTrigger={false}>
      {WHENS.filter((when) => !scheduledOnly || when !== "ask").map((when) => (
        <SelectItem key={when} value={when}>
          {WHEN_LABEL[when]}
        </SelectItem>
      ))}
    </SelectContent>
  </Select>
);

export const TimePick = ({
  draft,
  onChange,
}: {
  draft: Draft;
  onChange: (draft: Draft) => void;
}) => (
  <ScheduleTimePicker
    disabled={false}
    onChange={(time) => onChange({ ...draft, time })}
    value={draft.time}
  />
);

/** Says back what Create will do, the check before a bot runs unattended. */
export const CreateSummary = ({ draft }: { draft: Draft }) => {
  const next = nextRun({ ...draft, id: "", paused: false, title: "" });
  return (
    <p className="text-muted-foreground text-sm">
      {next
        ? `First result: ${next}, if Dream is running. It works on its own, with full access to its folder and tools.`
        : "It waits until you send it something."}
    </p>
  );
};

export const PageTitle = ({ children }: { children: ReactNode }) => (
  <h1 className="text-balance font-semibold text-2xl tracking-tight">
    {children}
  </h1>
);

export const BLANK: Draft = {
  job: "",
  name: "",
  time: "08:00",
  when: "weekdays",
};
