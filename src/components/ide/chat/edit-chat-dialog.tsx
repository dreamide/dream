import { useTranslations } from "next-intl";
import { type FormEventHandler, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { ChatConfig } from "@/types/ide";
import { useIdeStore } from "../ide-store";

export interface EditChatDialogProps {
  onClose: () => void;
  onEditValueChange: (value: string) => void;
  onSubmit: FormEventHandler<HTMLFormElement>;
  editValue: string;
  open: boolean;
}

export const EditChatDialog = ({
  editValue,
  onClose,
  onEditValueChange,
  onSubmit,
  open,
}: EditChatDialogProps) => {
  const chatT = useTranslations("chat");
  const commonT = useTranslations("common");

  return (
    <Dialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen) {
          onClose();
        }
      }}
      open={open}
    >
      <DialogContent className="sm:max-w-sm">
        <form className="space-y-4" onSubmit={onSubmit}>
          <DialogHeader>
            <DialogTitle className="text-base leading-6">
              {chatT("editChat")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2">
            <Label htmlFor="edit-chat-name">{commonT("name")}</Label>
            <Input
              autoFocus
              id="edit-chat-name"
              onChange={(event) => onEditValueChange(event.target.value)}
              placeholder={commonT("enterName")}
              value={editValue}
            />
          </div>
          <DialogFooter>
            <Button onClick={onClose} type="button" variant="outline">
              {commonT("cancel")}
            </Button>
            <Button disabled={editValue.trim().length === 0} type="submit">
              {commonT("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};

/**
 * Renames `chat`, keeping its own draft of the title. Shown while `chat` is
 * set; `onClose` clears it.
 */
export const RenameChatDialog = ({
  chat,
  onClose,
}: {
  chat: ChatConfig | null;
  onClose: () => void;
}) => {
  const updateChat = useIdeStore((state) => state.updateChat);
  const [draft, setDraft] = useState<{ chatId: string; value: string } | null>(
    null,
  );
  const value =
    chat && draft?.chatId === chat.id ? draft.value : (chat?.title ?? "");
  return (
    <EditChatDialog
      editValue={value}
      onClose={() => {
        setDraft(null);
        onClose();
      }}
      onEditValueChange={(next) =>
        chat && setDraft({ chatId: chat.id, value: next })
      }
      onSubmit={(event) => {
        event.preventDefault();
        const title = value.trim();
        if (!chat || !title) return;
        updateChat(chat.id, (current) => ({ ...current, title }));
        setDraft(null);
        onClose();
      }}
      open={chat !== null}
    />
  );
};
