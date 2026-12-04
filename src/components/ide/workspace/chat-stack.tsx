import { memo } from "react";
import type { ChatConfig, ProjectConfig } from "@/types/ide";
import { ChatPanel } from "../chat-panel";
import {
  CHAT_PANEL_MIN_HEIGHT_PX,
  WORKSPACE_VIEWPORT_BACKGROUND,
} from "./constants";

export interface WorkspaceChatStackProps {
  active: boolean;
  activeChatId: string | null;
  mountedChats: ChatConfig[];
  project: ProjectConfig;
}

/**
 * The project's active chat, with the other mounted chats hidden beside it.
 * Every chat keeps the same element tree whether it shows or not, so
 * switching back does not remount its panel: it keeps its scroll position
 * and stays attached to an in-flight response.
 */
const WorkspaceChatStackImpl = ({
  active,
  activeChatId,
  mountedChats,
  project,
}: WorkspaceChatStackProps) => (
  <div
    className="flex min-h-0 flex-1"
    style={{
      backgroundColor: WORKSPACE_VIEWPORT_BACKGROUND,
      minHeight: CHAT_PANEL_MIN_HEIGHT_PX,
    }}
  >
    {mountedChats.map((chat) => {
      const shown = chat.id === activeChatId;
      return (
        <div
          aria-hidden={shown ? undefined : true}
          className={shown ? "flex min-h-0 min-w-0 flex-1" : "hidden"}
          data-chat-id={chat.id}
          inert={!shown}
          key={chat.id}
        >
          <div className="flex h-full min-w-0 flex-1 flex-col">
            <ChatPanel
              isActive={shown && active}
              isProjectActive={shown && active}
              project={project}
              chat={chat}
            />
          </div>
        </div>
      );
    })}
  </div>
);

export const WorkspaceChatStack = memo(WorkspaceChatStackImpl);
WorkspaceChatStack.displayName = "WorkspaceChatStack";
