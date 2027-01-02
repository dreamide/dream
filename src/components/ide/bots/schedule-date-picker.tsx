import { format, parseISO } from "date-fns";
import { CalendarIcon } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { useState } from "react";
import {
  de,
  enUS,
  es,
  fr,
  it,
  ja,
  ko,
  pt,
  vi,
  zhCN,
  zhTW,
} from "react-day-picker/locale";
import { Button } from "@/components/ui/button";
import { Calendar } from "@/components/ui/calendar";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";

const locales = {
  de,
  en: enUS,
  es,
  fr,
  it,
  ja,
  ko,
  pt,
  vi,
  "zh-Hans": zhCN,
  "zh-Hant": zhTW,
};

export function ScheduleDatePicker({
  disabled,
  id,
  onChange,
  value,
}: {
  disabled: boolean;
  id: string;
  onChange: (value: string) => void;
  value: string;
}) {
  const locale = useLocale();
  const t = useTranslations("schedules");
  const [open, setOpen] = useState(false);
  const date = parseISO(value);

  return (
    <Popover open={open && !disabled} onOpenChange={setOpen}>
      <PopoverTrigger
        disabled={disabled}
        id={id}
        render={
          <Button
            className="w-full justify-between bg-surface-50 text-sm font-normal"
            type="button"
            variant="outline"
          />
        }
      >
        {date.toLocaleDateString(locale, { dateStyle: "medium" })}
        <CalendarIcon className="text-muted-foreground" />
      </PopoverTrigger>
      <PopoverContent
        align="start"
        aria-label={t("date")}
        className="w-auto max-h-(--available-height) overflow-auto p-0"
      >
        <Calendar
          defaultMonth={date}
          locale={locales[locale]}
          mode="single"
          required
          selected={date}
          onSelect={(day) => {
            onChange(format(day, "yyyy-MM-dd"));
            setOpen(false);
          }}
        />
      </PopoverContent>
    </Popover>
  );
}
