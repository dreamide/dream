import { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import type { ComponentProps } from "react";
import { DayPicker } from "react-day-picker";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const calendarButton = buttonVariants({ variant: "ghost", size: "icon-sm" });

function Calendar({
  className,
  classNames,
  components,
  ...props
}: ComponentProps<typeof DayPicker>) {
  return (
    <DayPicker
      data-slot="calendar"
      showOutsideDays
      className={cn("w-fit p-3", className)}
      classNames={{
        months: "relative flex gap-4",
        month: "flex flex-col gap-3",
        nav: "absolute inset-x-0 top-0 flex justify-between",
        button_previous: calendarButton,
        button_next: calendarButton,
        month_caption:
          "flex h-8 items-center justify-center text-sm font-medium",
        month_grid: "w-full border-collapse",
        weekdays: "flex",
        weekday: "w-8 text-xs font-normal text-muted-foreground",
        week: "mt-1 flex",
        day: "group/day size-8 rounded-md p-0 text-center",
        day_button: cn(
          calendarButton,
          "text-sm font-normal tabular-nums focus-visible:ring-2 focus-visible:ring-ring group-data-[selected=true]/day:bg-primary group-data-[selected=true]/day:text-primary-foreground",
        ),
        today: "bg-muted text-foreground",
        outside: "text-muted-foreground",
        disabled: "opacity-50",
        hidden: "invisible",
        ...classNames,
      }}
      components={{
        Chevron: ({ orientation }) =>
          orientation === "left" ? <ChevronLeftIcon /> : <ChevronRightIcon />,
        ...components,
      }}
      {...props}
    />
  );
}

export { Calendar };
