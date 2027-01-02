import { ClockIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

const pad = (n: number) => String(n).padStart(2, "0");
const minutes = Array.from({ length: 60 }, (_, i) => pad(i));
const hours24 = minutes.slice(0, 24);
const hours12 = ["12", ...minutes.slice(1, 12)];

function clockLabels(locale: string) {
  const names = new Intl.DisplayNames(locale, { type: "dateTimeField" });
  const clock = new Intl.DateTimeFormat(locale, {
    hour: "numeric",
    timeZone: "UTC",
  });
  const periods = clock.resolvedOptions().hour12
    ? [0, 12].map(
        (hour) =>
          clock
            .formatToParts(Date.UTC(2000, 0, 1, hour))
            .find((part) => part.type === "dayPeriod")?.value ??
          (hour ? "PM" : "AM"),
      )
    : null;
  return {
    hour: names.of("hour") ?? "HH",
    minute: names.of("minute") ?? "mm",
    dayPeriod: names.of("dayPeriod") ?? "AM/PM",
    periods,
  };
}

function TimeColumn({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: string[];
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <ScrollArea className="h-42 max-h-[calc(var(--available-height)-1rem)] flex-1">
      <ToggleGroup
        aria-label={label}
        className="w-full bg-transparent p-1 dark:bg-transparent"
        orientation="vertical"
        value={[value]}
        onValueChange={([next]) => onChange(next ?? value)}
      >
        {options.map((option) => (
          <ToggleGroupItem
            className="h-8 tabular-nums hover:bg-muted aria-pressed:bg-muted group-data-vertical/toggle-group:justify-center"
            key={option}
            value={option}
          >
            {option}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </ScrollArea>
  );
}

/** Edit a local wall-clock time, keeping the schedule value in 24-hour HH:mm. */
export function ScheduleTimePicker({
  disabled,
  id,
  onChange,
  value,
}: {
  disabled: boolean;
  id?: string;
  onChange: (value: string) => void;
  value: string;
}) {
  const locale = useLocale();
  const t = useTranslations("schedules");
  const label = t("time");
  const anchor = useRef<HTMLDivElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const names = useMemo(() => clockLabels(locale), [locale]);
  const { periods } = names;
  const [hour, minute] = (value || "09:00").split(":");
  const displayedHour = periods ? pad(Number(hour) % 12 || 12) : hour;
  // A partial edit has no schedulable time. Remember the period while typing.
  const [edit, setEdit] = useState<{ text: string; pm: boolean } | null>(null);
  const pm = value ? Number(hour) >= 12 : (edit?.pm ?? false);
  const period = periods?.[pm ? 1 : 0];

  const toTime = (h: number, m: string, afternoon = pm) => {
    const hour24 =
      periods && h >= 1 && h <= 12 ? (h % 12) + (afternoon ? 12 : 0) : h;
    return `${pad(hour24)}:${m}`;
  };
  const select = (h = displayedHour, m = minute, afternoon = pm) => {
    setEdit(null);
    onChange(toTime(Number(h), m, afternoon));
  };

  return (
    <InputGroup ref={anchor}>
      <InputGroupInput
        aria-label={label}
        aria-invalid={Boolean(edit && !value)}
        className="tabular-nums"
        disabled={disabled}
        id={id}
        onBlur={() => {
          if (value) setEdit(null);
        }}
        onChange={(event) => {
          const text = event.target.value;
          setEdit({ text, pm });
          const match = /^([01]?\d|2[0-3]):?([0-5]\d)$/.exec(text);
          onChange(match ? toTime(Number(match[1]), match[2]) : "");
        }}
        placeholder="HH:mm"
        value={edit?.text ?? (value && `${displayedHour}:${minute}`)}
      />
      <InputGroupAddon align="inline-end">
        <Popover>
          <PopoverTrigger
            aria-label={period ? `${label} (${period})` : label}
            disabled={disabled}
            render={<InputGroupButton size={period ? "sm" : "icon-sm"} />}
          >
            {period}
            <ClockIcon />
          </PopoverTrigger>
          {!disabled && (
            <PopoverContent
              anchor={anchor}
              aria-label={label}
              className="w-(--anchor-width) min-w-44 flex-row gap-1 p-1"
              ref={popup}
              initialFocus={() => {
                const selected = popup.current?.querySelectorAll<HTMLElement>(
                  '[aria-pressed="true"]',
                );
                selected?.forEach((item) => {
                  item.scrollIntoView({ block: "center" });
                });
                return selected?.[0];
              }}
            >
              <TimeColumn
                label={names.hour}
                options={periods ? hours12 : hours24}
                value={displayedHour}
                onChange={(h) => select(h)}
              />
              <TimeColumn
                label={names.minute}
                options={minutes}
                value={minute}
                onChange={(m) => select(displayedHour, m)}
              />
              {periods && period && (
                <TimeColumn
                  label={names.dayPeriod}
                  options={periods}
                  value={period}
                  onChange={(p) =>
                    select(displayedHour, minute, p === periods[1])
                  }
                />
              )}
            </PopoverContent>
          )}
        </Popover>
      </InputGroupAddon>
    </InputGroup>
  );
}
