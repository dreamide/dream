// The frame of each of a Bot's right-panel views (bot-panels.ts): the
// header every right-panel view has (its icon closes the panel, its title,
// its own actions, expand) and a scrolling body.
import {
  type ComponentType,
  createContext,
  type ReactNode,
  useContext,
  useState,
} from "react";
import { createPortal } from "react-dom";
import type { ProjectConfig } from "@/types/ide";
import { RightPanelExpandButton } from "../right-panel-expand-button";
import { RightPanelHeaderIconButton } from "../right-panel-header-icon-button";

const BotPanelHeaderSlotContext = createContext<HTMLElement | null>(null);

/** Places a Bot panel view's own actions into its header beside expand. */
export const BotPanelHeaderActions = ({
  children,
}: {
  children: ReactNode;
}) => {
  const slot = useContext(BotPanelHeaderSlotContext);
  return slot ? createPortal(children, slot) : null;
};

/** What the right panel gives each of a Bot's views. */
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
  scrollable = true,
  title,
}: {
  actions?: ReactNode;
  children: ReactNode;
  expanded?: boolean;
  icon: ComponentType<{ className?: string }>;
  onClosePanel: () => void;
  onToggleExpanded?: () => void;
  scrollable?: boolean;
  title: string;
}) => {
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  return (
    <BotPanelHeaderSlotContext.Provider value={headerSlot}>
      <div className="flex h-full min-h-0 flex-col overflow-hidden">
        <div className="flex min-h-[50px] shrink-0 items-center gap-2 border-surface-200 border-b bg-surface-50 px-3 py-2 dark:border-surface-800 dark:bg-surface-900">
          <RightPanelHeaderIconButton icon={icon} onClose={onClosePanel} />
          <span className="min-w-0 truncate font-medium text-sm">{title}</span>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {actions}
            <div className="contents" ref={setHeaderSlot} />
            {onToggleExpanded ? (
              <RightPanelExpandButton
                expanded={expanded}
                onToggle={onToggleExpanded}
              />
            ) : null}
          </div>
        </div>
        <div
          className={
            scrollable
              ? "min-h-0 flex-1 overflow-y-auto"
              : "min-h-0 flex-1 overflow-hidden"
          }
          data-right-panel-body
        >
          {children}
        </div>
      </div>
    </BotPanelHeaderSlotContext.Provider>
  );
};
