import { FolderOpen } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { getApiErrorMessage } from "@/lib/api-client";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ChatConfig } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { HOME_FOLDER_INPUT } from "../open-project/folder-path";
import { FolderPathField } from "../open-project/folder-path-field";

/**
 * A folder name from a chat's title: its letters and digits, runs of
 * anything else as one dash, at most 48 characters; `chat` when nothing
 * is left.
 */
export const folderNameForChat = (title: string) =>
  title
    .normalize("NFC")
    .toLocaleLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48)
    .replace(/-+$/, "") || "chat";

export interface ConvertChatDialogProps {
  chat: Pick<ChatConfig, "id" | "title">;
  /** The Host the chat's folder is on; the new folder is there too. */
  hostId: string;
  onClose: () => void;
}

/**
 * Turns a standalone chat into a Project: the person names a new folder on
 * the chat's Host, typed with that Host's folders listed (or picked with the
 * system's dialog on this computer), and the chat folder moves there.
 */
export const ConvertChatDialog = ({
  chat,
  hostId,
  onClose,
}: ConvertChatDialogProps) => {
  const t = useTranslations("projects");
  const sshT = useTranslations("sshHosts");
  const openT = useTranslations("openProject");
  const convertStandaloneChat = useIdeStore((s) => s.convertStandaloneChat);
  const desktop = getClientPlatform().desktop;
  const folderName = folderNameForChat(chat.title);
  const [path, setPath] = useState(`${HOME_FOLDER_INPUT}${folderName}`);
  const [converting, setConverting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const convert = async () => {
    const destination = path.trim();
    if (!destination || converting) return;
    setConverting(true);
    setError(null);
    const result = await convertStandaloneChat(chat.id, destination);
    setConverting(false);
    if (result.ok) {
      onClose();
    } else if (result.reason === "busy") {
      setError(t("convertBusy"));
    } else if (result.reason === "failed") {
      setError(getApiErrorMessage(result.error, t("convertFailed")));
    } else {
      setError(t("convertFailed"));
    }
  };

  const browse = async () => {
    const parent = await desktop?.pickProjectDirectory();
    if (!parent) return;
    const separator = parent.includes("\\") ? "\\" : "/";
    setPath(
      `${parent.endsWith(separator) ? parent : `${parent}${separator}`}${folderName}`,
    );
    setError(null);
  };

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !converting) onClose();
      }}
      open
    >
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("turnIntoProject")}</DialogTitle>
          <DialogDescription>{t("convertDescription")}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            void convert();
          }}
        >
          <div className="grid gap-1.5">
            <Label htmlFor="convert-chat-path">{t("convertFolderLabel")}</Label>
            <FolderPathField
              hostId={hostId}
              id="convert-chat-path"
              onChange={(next) => {
                setPath(next);
                setError(null);
              }}
              trailing={
                desktop && hostId === LOCAL_HOST_ID ? (
                  <Button
                    disabled={converting}
                    onClick={() => void browse()}
                    type="button"
                    variant="outline"
                  >
                    <FolderOpen className="size-4" />
                    {openT("browse")}
                  </Button>
                ) : null
              }
              value={path}
            />
            {error ? (
              <p className="break-words text-destructive text-xs" role="alert">
                {error}
              </p>
            ) : null}
          </div>
          <DialogFooter>
            <Button
              disabled={converting}
              onClick={onClose}
              type="button"
              variant="ghost"
            >
              {sshT("cancel")}
            </Button>
            <Button disabled={converting || !path.trim()} type="submit">
              {converting ? <Spinner className="size-3.5" /> : null}
              {t("convertSubmit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
