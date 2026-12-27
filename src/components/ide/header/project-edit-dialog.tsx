import {
  getProjectHostId,
  LOCAL_HOST_ID,
} from "@dream/protocol/catalog-entries.js";
import { Folder, FolderOpen, Pencil, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type FormEvent, useEffect, useRef, useState } from "react";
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
import { Spinner } from "@/components/ui/spinner";
import { apiClient, getApiErrorMessage } from "@/lib/api-client";
import { getClientPlatform } from "@/lib/connections/platform";
import type { ProjectConfig } from "@/types/ide";
import type { FolderProblem } from "../store/project-folder";
import {
  type ProjectChatChanges,
  ProjectChatDefaults,
} from "./project-chat-defaults";
import { normalizeProjectIconResponse } from "./project-icon";
import { ProjectTabIcon } from "./project-tab-icon";

export type ProjectEditChanges = ProjectChatChanges &
  Partial<Pick<ProjectConfig, "icon">>;

export type FolderEdit = {
  path: string;
  signal: AbortSignal;
  onCommit: () => void;
};

export type ProjectEditTarget = {
  id: string;
  name: string;
};

export const ProjectEditDialog = ({
  onClose,
  onSubmit,
  onValueChange,
  project,
  value,
}: {
  onClose: () => void;
  onSubmit: (
    changes: ProjectEditChanges,
    folder?: FolderEdit,
  ) => Promise<FolderProblem | null>;
  onValueChange: (value: string) => void;
  project: ProjectConfig;
  value: string;
}) => {
  const commonT = useTranslations("common");
  const projectsT = useTranslations("projects");
  const sshT = useTranslations("sshHosts");
  const openT = useTranslations("openProject");
  const desktop =
    getProjectHostId(project) === LOCAL_HOST_ID
      ? getClientPlatform().desktop
      : null;
  // Keep edits local until Save. Only changed fields replace live project data.
  const [changes, setChanges] = useState<ProjectEditChanges>({});
  const draft = { ...project, ...changes };
  const updateDraft = (patch: ProjectEditChanges) =>
    setChanges((previous) => ({ ...previous, ...patch }));
  const iconInputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [folder, setFolder] = useState<string | null>(null);
  const [folderError, setFolderError] = useState<string | null>(null);
  const [phase, setPhase] = useState<"idle" | "checking" | "committing">(
    "idle",
  );
  const saving = phase !== "idle";
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const cancel = () => {
    if (phase === "committing") return;
    pending.current?.abort();
    onClose();
  };
  const path = folder ?? project.path;
  const canSave = !uploading && !saving && !!value.trim() && !!path.trim();
  const changeFolder = (next: string) => {
    setFolder(next);
    setFolderError(null);
  };
  const browse = async () => {
    try {
      const picked = await desktop?.pickProjectDirectory();
      if (picked) changeFolder(picked);
    } catch (failure) {
      setFolderError(getApiErrorMessage(failure, projectsT("folderFailed")));
    }
  };
  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSave || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setPhase("checking");
    setFolderError(null);
    try {
      const problem = await onSubmit(
        changes,
        path.trim() === project.path
          ? undefined
          : {
              path,
              signal: controller.signal,
              onCommit: () => setPhase("committing"),
            },
      );
      if (problem) setFolderError(projectsT(problem));
    } catch (failure) {
      setFolderError(getApiErrorMessage(failure, projectsT("folderFailed")));
    } finally {
      pending.current = null;
      setPhase("idle");
    }
  };
  const resetIcon = async () => {
    setUploading(true);
    setError(null);
    try {
      const payload = await apiClient.projectIcon(
        { projectPath: project.path },
        { hostId: getProjectHostId(project) },
      );
      updateDraft({ icon: normalizeProjectIconResponse(payload.icon) });
    } catch {
      setError(projectsT("iconSaveFailed"));
    } finally {
      setUploading(false);
    }
  };
  const uploadIcon = async (file: File) => {
    setUploading(true);
    setError(null);
    let objectUrl: string | null = null;
    try {
      if (file.size > 5 * 1024 * 1024) throw new Error("Image too large");
      objectUrl = URL.createObjectURL(file);
      const image = new Image();
      image.src = objectUrl;
      await image.decode();
      const scale = Math.min(
        1,
        128 / Math.max(image.naturalWidth, image.naturalHeight),
      );
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Unable to process image");
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      updateDraft({
        icon: {
          path: canvas.toDataURL("image/png"),
          mimeType: "image/png",
          source: "custom",
          mtimeMs: Date.now(),
        },
      });
    } catch {
      setError(projectsT("iconSaveFailed"));
    } finally {
      if (objectUrl) URL.revokeObjectURL(objectUrl);
      setUploading(false);
    }
  };
  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open) cancel();
      }}
      open
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-xl sm:p-8">
        <form className="space-y-6" onSubmit={handleSubmit}>
          <DialogHeader>
            <DialogTitle className="text-base leading-6">
              {projectsT("editProject")}
            </DialogTitle>
          </DialogHeader>
          <div className="space-y-2" inert={saving}>
            <Label htmlFor="edit-project-name">{commonT("name")}</Label>
            <Input
              autoFocus
              id="edit-project-name"
              onChange={(event) => onValueChange(event.target.value)}
              placeholder={commonT("enterName")}
              value={value}
            />
          </div>
          {!project.worktree && !project.standalone && (
            <div className="space-y-2" inert={saving}>
              <Label htmlFor="edit-project-folder">{sshT("folderPath")}</Label>
              <div className="flex items-center gap-2">
                <Input
                  id="edit-project-folder"
                  aria-describedby="edit-project-folder-hint"
                  aria-invalid={!!folderError}
                  autoCapitalize="off"
                  autoComplete="off"
                  autoCorrect="off"
                  className="min-w-0 font-mono"
                  onChange={(event) => changeFolder(event.target.value)}
                  spellCheck={false}
                  value={path}
                />
                {desktop && (
                  <Button onClick={browse} type="button" variant="outline">
                    <FolderOpen className="size-4" />
                    {openT("browse")}
                  </Button>
                )}
              </div>
              <p
                className="text-muted-foreground text-xs"
                id="edit-project-folder-hint"
              >
                {projectsT("folderHint")}
              </p>
              {folderError && (
                <p
                  role="alert"
                  className="break-words text-destructive text-sm"
                >
                  {folderError}
                </p>
              )}
            </div>
          )}
          <div className="space-y-2" inert={saving}>
            <Label htmlFor="browse-project-icon">
              {projectsT("iconUpload")}
            </Label>
            <input
              ref={iconInputRef}
              hidden
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,image/avif,image/bmp,.ico"
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = "";
                if (file) void uploadIcon(file);
              }}
              disabled={uploading}
            />
            <div className="flex items-center gap-2">
              <button
                id="browse-project-icon"
                type="button"
                aria-label={projectsT("changeIcon")}
                title={projectsT("changeIcon")}
                aria-busy={uploading}
                className="group relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-lg border bg-muted text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
                disabled={uploading}
                onClick={() => iconInputRef.current?.click()}
              >
                {uploading ? (
                  <Spinner className="size-5" />
                ) : (
                  <ProjectTabIcon
                    hostId={getProjectHostId(project)}
                    className="size-8"
                    icon={draft.icon}
                    projectName={project.name}
                    projectPath={project.path}
                    fallback={<Folder className="size-6" />}
                  />
                )}
                <span
                  aria-hidden="true"
                  className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
                >
                  <Pencil className="size-4" />
                </span>
              </button>
              {draft.icon?.source === "custom" ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  className="text-muted-foreground"
                  aria-label={projectsT("resetIcon")}
                  title={projectsT("resetIcon")}
                  disabled={uploading}
                  onClick={() => void resetIcon()}
                >
                  <X className="size-4" />
                </Button>
              ) : null}
            </div>
            {error ? (
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
            ) : null}
          </div>
          <div inert={saving}>
            <ProjectChatDefaults project={draft} onChange={updateDraft} />
          </div>
          <DialogFooter>
            <Button
              disabled={phase === "committing"}
              onClick={cancel}
              type="button"
              variant="outline"
            >
              {commonT("cancel")}
            </Button>
            <Button disabled={!canSave} type="submit">
              {saving && <Spinner className="size-4" />}
              {commonT("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
};
