import { cva } from "class-variance-authority";
import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The background of a row in a sidebar or list. A selected row keeps its color
 * under the pointer. Use it alone on a row that holds other buttons and so
 * can't be one itself, with `px-2 py-1.5` inside.
 */
export const listRowVariants = cva("rounded-md", {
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
  selected = false,
  ...props
}: Omit<ComponentProps<typeof Button>, "className" | "size" | "variant"> & {
  className?: string;
  selected?: boolean;
}) {
  return (
    <Button
      className={cn(
        // The border makes up the last of 8px of padding.
        "h-auto w-full justify-start gap-3 p-[7px] text-start font-normal text-sm text-foreground transition-none",
        listRowVariants({ selected }),
        className,
      )}
      type="button"
      variant="ghost"
      {...props}
    />
  );
}
