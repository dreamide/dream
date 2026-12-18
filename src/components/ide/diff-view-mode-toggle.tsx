import { Columns2, Rows3 } from "lucide-react";
import { useTranslations } from "next-intl";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DiffViewMode } from "./changes";

export function DiffViewModeToggle({
  mode,
  onChange,
}: {
  mode: DiffViewMode;
  onChange: (mode: DiffViewMode) => void;
}) {
  const panelsT = useTranslations("panels");
  return (
    <ToggleGroup
      aria-label={`${panelsT("unifiedDiff")} / ${panelsT("splitDiff")}`}
      onValueChange={(groupValue) => {
        // Pressing the selected item would clear the group; one mode is always chosen.
        const [value] = groupValue;
        if (value === "unified" || value === "split") {
          onChange(value);
        }
      }}
      size="sm"
      value={[mode]}
    >
      <ToggleGroupItem
        aria-label={panelsT("unifiedDiff")}
        title={panelsT("unifiedDiff")}
        value="unified"
      >
        <Rows3 />
      </ToggleGroupItem>
      <ToggleGroupItem
        aria-label={panelsT("splitDiff")}
        title={panelsT("splitDiff")}
        value="split"
      >
        <Columns2 />
      </ToggleGroupItem>
    </ToggleGroup>
  );
}
