import type { UIMessage } from "ai";
import { type ReactNode, useContext, useMemo, useState } from "react";
import { CopyProjectImageButton } from "../copy-project-image-button";
import { ImageViewer } from "../image-viewer";
import { ChatImages } from "../imagine/chat-image";
import { chatImageFiles } from "./chat-image-files";

/** Opens a chat's images in the viewer, unless its workspace has its own. */
export const ChatImageViewer = ({
  active,
  children,
  messages,
  projectPath,
}: {
  active: boolean;
  children: ReactNode;
  messages: readonly UIMessage[];
  projectPath: string;
}) => {
  const workspaceImages = useContext(ChatImages);
  const [selected, setSelected] = useState<string | null>(null);
  const ownImages = useMemo(
    () => ({ projectPath: null, show: setSelected }),
    [],
  );
  const files = useMemo(
    () => (selected ? chatImageFiles(messages, projectPath) : []),
    [messages, projectPath, selected],
  );
  const index = selected ? files.indexOf(selected) : -1;

  return (
    <ChatImages.Provider value={workspaceImages ?? ownImages}>
      {children}
      {active && selected ? (
        <ImageViewer
          actions={
            <CopyProjectImageButton
              className="text-muted-foreground hover:text-foreground"
              file={selected}
              projectPath={projectPath}
              size="icon-sm"
              variant="ghost"
            />
          }
          file={selected}
          next={index < 0 ? null : (files[index + 1] ?? null)}
          onClose={() => setSelected(null)}
          onShow={setSelected}
          previous={files[index - 1] ?? null}
          projectPath={projectPath}
        />
      ) : null}
    </ChatImages.Provider>
  );
};
