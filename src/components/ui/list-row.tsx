import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The background of a row in a list where one is selected. A selected row keeps
 * its color under the pointer. Use it alone on a row that holds other buttons
 * and so can't be one itself.
 */
export const listRowVariants = cva("", {
  variants: {
    selected: {
      true: "bg-surface-200 hover:bg-surface-200 dark:bg-surface-800 dark:hover:bg-surface-800",
      false: "hover:bg-surface-200/60 dark:hover:bg-surface-800/60",
    },
  },
  defaultVariants: { selected: false },
});

/**
 * A full-width button for one row of such a list. The caller says what being
 * selected means with `aria-current` or `aria-pressed`.
 */
export function ListRow({
  className,
  selected,
  ...props
}: Omit<ComponentProps<typeof Button>, "className" | "size" | "variant"> & {
  className?: string;
  selected: boolean;
}) {
  return (
    <Button
      className={cn(
        "h-auto w-full justify-start gap-3 px-2 py-2 text-start font-normal text-sm text-foreground transition-none",
        listRowVariants({ selected }),
        className,
      )}
      type="button"
      variant="ghost"
      {...props}
    />
  );
}
