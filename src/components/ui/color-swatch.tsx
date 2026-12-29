import { cn } from "@/lib/utils";

export const ColorSwatch = ({
  label,
  selected,
  background,
  onSelect,
}: {
  label: string;
  selected: boolean;
  background: string;
  onSelect: () => void;
}) => (
  <button
    aria-label={label}
    aria-pressed={selected}
    className={cn(
      "size-6 rounded-full border border-border shadow-xs outline-none transition-all hover:scale-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background",
      selected
        ? "ring-2 ring-primary ring-offset-2 ring-offset-background"
        : "ring-1 ring-transparent",
    )}
    onClick={onSelect}
    style={{
      background,
    }}
    title={label}
    type="button"
  />
);
