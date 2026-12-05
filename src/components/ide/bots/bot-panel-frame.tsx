// The frame of a Bot's profile in its right panel (bot-panels.ts): the
// header every right-panel view has (its icon closes the panel, its title,
// its tabs, its own actions, expand) and a scrolling body.
import type { ComponentType, ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { ProjectConfig } from "@/types/ide";
import { RightPanelExpandButton } from "../right-panel-expand-button";
import { RightPanelHeaderIconButton } from "../right-panel-header-icon-button";

/** What the right panel gives a Bot's profile. */
export interface BotPanelProps {
  /** Whether the panel is on screen. */
  active: boolean;
  expanded?: boolean;
  onClosePanel: () => void;
  onToggleExpanded?: () => void;
  project: ProjectConfig;
}

export const BotPanelFrame = ({
  actions,
  children,
  expanded = false,
  icon,
  onClosePanel,
  onToggleExpanded,
  tabs,
  title,
}: {
  actions?: ReactNode;
  children: ReactNode;
  expanded?: boolean;
  icon: ComponentType<{ className?: string }>;
  onClosePanel: () => void;
  onToggleExpanded?: () => void;
  /** View switcher rendered in the header next to the title. */
  tabs?: ReactNode;
  title: string;
}) => (
  <div className="flex h-full min-h-0 flex-col overflow-hidden">
    <div className="flex min-h-[50px] shrink-0 items-center gap-2 border-surface-200 border-b bg-surface-50 px-3 py-2 dark:border-surface-800 dark:bg-surface-900">
      <RightPanelHeaderIconButton icon={icon} onClose={onClosePanel} />
      <span
        className={cn("min-w-0 truncate font-medium text-sm", tabs && "mr-2")}
      >
        {title}
      </span>
      {tabs}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        {actions}
        {onToggleExpanded ? (
          <RightPanelExpandButton
            expanded={expanded}
            onToggle={onToggleExpanded}
          />
        ) : null}
      </div>
    </div>
    <div className="min-h-0 flex-1 overflow-y-auto" data-right-panel-body>
      {children}
    </div>
  </div>
);
