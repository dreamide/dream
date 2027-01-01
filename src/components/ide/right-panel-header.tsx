import type { ComponentType, ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { RightPanelExpandButton } from "./right-panel-expand-button";
import { RightPanelHeaderIconButton } from "./right-panel-header-icon-button";

/** The leading tool icon closes the panel. View actions sit before Expand. */
export function RightPanelHeader({
  children,
  count,
  expanded = false,
  icon,
  onClose,
  onToggleExpanded,
  title,
}: {
  children?: ReactNode;
  count?: number;
  expanded?: boolean;
  icon: ComponentType<{ className?: string }>;
  onClose: () => void;
  onToggleExpanded?: () => void;
  title: string;
}) {
  return (
    <header className="flex min-h-[50px] shrink-0 items-center gap-2 border-b border-surface-200 bg-surface-50 px-3 py-2 text-sm font-medium dark:border-surface-800 dark:bg-surface-900">
      <RightPanelHeaderIconButton icon={icon} onClose={onClose} />
      <h2 className="flex min-w-0 flex-1 items-center gap-1.5" title={title}>
        <span className="truncate">{title}</span>
        {count !== undefined && (
          <Badge
            className="min-w-5 bg-surface-200 px-1.5 text-[11px] text-surface-600 tabular-nums dark:bg-surface-800 dark:text-surface-300"
            variant="secondary"
          >
            {count}
          </Badge>
        )}
      </h2>
      {children}
      {onToggleExpanded && (
        <RightPanelExpandButton
          expanded={expanded}
          onToggle={onToggleExpanded}
        />
      )}
    </header>
  );
}
