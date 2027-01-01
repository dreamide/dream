import type { ComponentType, ReactNode } from "react";
import { RightPanelExpandButton } from "./right-panel-expand-button";
import { RightPanelHeaderIconButton } from "./right-panel-header-icon-button";

/** The leading tool icon closes the panel. View actions sit before Expand. */
export function RightPanelHeader({
  children,
  expanded = false,
  icon,
  onClose,
  onToggleExpanded,
  title,
}: {
  children?: ReactNode;
  expanded?: boolean;
  icon: ComponentType<{ className?: string }>;
  onClose: () => void;
  onToggleExpanded?: () => void;
  title: string;
}) {
  return (
    <header className="flex min-h-[50px] shrink-0 items-center gap-2 border-b border-surface-200 bg-surface-50 px-3 py-2 text-sm font-medium dark:border-surface-800 dark:bg-surface-900">
      <RightPanelHeaderIconButton icon={icon} onClose={onClose} />
      <h2 className="min-w-0 flex-1 truncate" title={title}>
        {title}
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
