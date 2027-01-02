import {
  Check,
  Copy,
  Ellipsis,
  GripVertical,
  Package,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";
import { MotionConfig, Reorder, useDragControls } from "motion/react";
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { listRowVariants } from "@/components/ui/list-row";
import { cn } from "@/lib/utils";
import type { SavedPrompt } from "@/types/ide";
import { useHostAway } from "../connection/host-away-notice";
import { useIdeStore } from "../ide-store";
import { useHostReadOnly } from "../settings/host-scope";
import {
  SettingsEmptyState,
  SettingsSectionHeader,
} from "../settings/settings-shared";
import { CreateSkillDialog } from "../skills/create-skill-dialog";
import { SavedPromptDialog } from "./saved-prompt-dialog";

type DialogState =
  | { mode: "create" }
  | { mode: "edit"; savedPrompt: SavedPrompt }
  | null;

/**
 * Settings > Prompts: the app-wide list of saved prompts. They are run from the
 * Run prompt menu in a chat's composer, not from here. The list sits on the
 * left; the selected prompt's text is shown on the right.
 */
export const SavedPromptsSettingsSection = () => {
  const t = useTranslations("savedPrompts");
  const _settingsT = useTranslations("settings");
  const commonT = useTranslations("common");
  const away = useHostAway({});
  const readOnly = useHostReadOnly();
  const skillsT = useTranslations("skills");
  const savedPrompts = useIdeStore((state) => state.savedPrompts);
  const activeProject = useIdeStore(
    (state) =>
      state.projects.find((project) => project.id === state.activeProjectId) ??
      null,
  );
  const [skillSource, setSkillSource] = useState<SavedPrompt | null>(null);
  const addSavedPrompt = useIdeStore((state) => state.addSavedPrompt);
  const updateSavedPrompt = useIdeStore((state) => state.updateSavedPrompt);
  const deleteSavedPrompt = useIdeStore((state) => state.deleteSavedPrompt);
  const moveSavedPrompt = useIdeStore((state) => state.moveSavedPrompt);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [pendingDeleteId, setPendingDeleteId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // The order shown while a prompt is dragged; it is saved on drop.
  const [dragOrder, setDragOrder] = useState<string[] | null>(null);
  const promptIds =
    dragOrder ?? savedPrompts.map((savedPrompt) => savedPrompt.id);

  // Fall back to the first prompt when nothing (or a deleted prompt) is selected.
  const selectedPrompt =
    savedPrompts.find((savedPrompt) => savedPrompt.id === selectedId) ??
    savedPrompts[0] ??
    null;

  return (
    <div className="space-y-4">
      <SettingsSectionHeader title={t("title")} description={t("description")}>
        <Button
          onClick={() => setDialog({ mode: "create" })}
          size="sm"
          type="button"
        >
          <Plus className="size-4" />
          {t("newPrompt")}
        </Button>
      </SettingsSectionHeader>

      {savedPrompts.length === 0 ? (
        <SettingsEmptyState>{t("emptyShort")}</SettingsEmptyState>
      ) : (
        <div className="grid min-h-[480px] grid-cols-[clamp(12rem,40%,18rem)_minmax(0,1fr)] overflow-hidden rounded-lg border border-surface-200 bg-white dark:border-surface-800 dark:bg-surface-950">
          <MotionConfig reducedMotion="user">
            <Reorder.Group
              axis="y"
              className="min-w-0 space-y-1 border-r p-2"
              onReorder={setDragOrder}
              values={promptIds}
            >
              {promptIds.map((promptId, index) => {
                const savedPrompt = savedPrompts.find(
                  (entry) => entry.id === promptId,
                );
                if (!savedPrompt) return null;
                const isSelected = savedPrompt.id === selectedPrompt?.id;
                const confirmingDelete = pendingDeleteId === savedPrompt.id;
                return (
                  <SavedPromptRow
                    isSelected={isSelected}
                    key={savedPrompt.id}
                    onDrop={() => {
                      if (dragOrder) moveSavedPrompt(savedPrompt.id, index);
                      setDragOrder(null);
                    }}
                    onMove={(offset) =>
                      moveSavedPrompt(savedPrompt.id, index + offset)
                    }
                    savedPrompt={savedPrompt}
                  >
                    <button
                      aria-current={isSelected ? "true" : undefined}
                      className="min-w-0 flex-1 truncate py-2 pr-2 pl-1 text-left text-sm outline-none focus-visible:underline"
                      onClick={() => setSelectedId(savedPrompt.id)}
                      onDoubleClick={() =>
                        setDialog({ mode: "edit", savedPrompt })
                      }
                      title={savedPrompt.name}
                      type="button"
                    >
                      {savedPrompt.name}
                    </button>
                    <div className="flex shrink-0 items-center gap-0.5">
                      <DropdownMenu
                        onOpenChange={(open) => {
                          if (!open) setPendingDeleteId(null);
                        }}
                      >
                        <DropdownMenuTrigger
                          render={
                            <Button
                              aria-label={`${commonT("more")} · ${savedPrompt.name}`}
                              className="text-muted-foreground hover:text-foreground"
                              size="icon-sm"
                              variant="ghost"
                            />
                          }
                        >
                          <Ellipsis className="size-4" />
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="end"
                          className="w-auto min-w-40"
                        >
                          <DropdownMenuItem
                            disabled={Boolean(away) || readOnly}
                            onClick={() => setSkillSource(savedPrompt)}
                          >
                            <Package />
                            {skillsT("saveAsSkill")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            onClick={() =>
                              setDialog({ mode: "edit", savedPrompt })
                            }
                          >
                            <Pencil />
                            {commonT("edit")}
                          </DropdownMenuItem>
                          <DropdownMenuItem
                            closeOnClick={confirmingDelete}
                            onBlur={() => setPendingDeleteId(null)}
                            onClick={() => {
                              if (confirmingDelete) {
                                deleteSavedPrompt(savedPrompt.id);
                                setPendingDeleteId(null);
                              } else {
                                setPendingDeleteId(savedPrompt.id);
                              }
                            }}
                            variant="destructive"
                          >
                            <Trash2 />
                            {confirmingDelete
                              ? t("deleteConfirm")
                              : commonT("delete")}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  </SavedPromptRow>
                );
              })}
            </Reorder.Group>
          </MotionConfig>
          <div className="relative min-w-0 overflow-auto p-4">
            {selectedPrompt ? (
              <>
                <CopyPromptButton
                  key={selectedPrompt.id}
                  text={selectedPrompt.prompt}
                />
                <p className="whitespace-pre-wrap break-words pr-10 text-sm leading-6">
                  {selectedPrompt.prompt}
                </p>
              </>
            ) : null}
          </div>
        </div>
      )}

      {dialog ? (
        <SavedPromptDialog
          initialValue={dialog.mode === "edit" ? dialog.savedPrompt : null}
          key={dialog.mode === "edit" ? dialog.savedPrompt.id : "create"}
          onClose={() => setDialog(null)}
          onSubmit={(value) => {
            if (dialog.mode === "edit") {
              updateSavedPrompt(dialog.savedPrompt.id, value);
            } else {
              addSavedPrompt(value);
            }
            setDialog(null);
          }}
        />
      ) : null}
      {skillSource ? (
        <CreateSkillDialog
          initialValue={{
            body: skillSource.prompt,
            description: skillSource.name,
            name: skillSource.name,
            userInvocationOnly: true,
          }}
          onClose={() => setSkillSource(null)}
          projectPath={activeProject ? activeProject.path : null}
        />
      ) : null}
    </div>
  );
};

/** One prompt in the list. Only its grip starts a drag. */
const SavedPromptRow = ({
  children,
  isSelected,
  onDrop,
  onMove,
  savedPrompt,
}: {
  children: ReactNode;
  isSelected: boolean;
  onDrop: () => void;
  onMove: (offset: -1 | 1) => void;
  savedPrompt: SavedPrompt;
}) => {
  const t = useTranslations("savedPrompts");
  const dragControls = useDragControls();
  const [isDragging, setIsDragging] = useState(false);

  return (
    <Reorder.Item
      className={cn(
        "relative flex items-center gap-1 pr-2",
        listRowVariants({ selected: isSelected || isDragging }),
        isDragging && "shadow-md",
      )}
      data-saved-prompt={savedPrompt.id}
      dragControls={dragControls}
      dragListener={false}
      layout="position"
      onDragEnd={() => {
        setIsDragging(false);
        onDrop();
      }}
      onDragStart={() => setIsDragging(true)}
      value={savedPrompt.id}
    >
      <button
        aria-keyshortcuts="ArrowUp ArrowDown"
        aria-label={`${t("reorder")} · ${savedPrompt.name}`}
        className="ml-1 flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        onKeyDown={(event) => {
          if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
          event.preventDefault();
          onMove(event.key === "ArrowUp" ? -1 : 1);
        }}
        onPointerDown={(event) => dragControls.start(event)}
        title={t("reorder")}
        type="button"
      >
        <GripVertical aria-hidden="true" className="size-4" />
      </button>
      {children}
    </Reorder.Item>
  );
};

const CopyPromptButton = ({ text }: { text: string }) => {
  const commonT = useTranslations("common");
  const [isCopied, setIsCopied] = useState(false);
  const timeoutRef = useRef<number>(0);

  useEffect(() => () => window.clearTimeout(timeoutRef.current), []);

  const handleCopy = async () => {
    if (!navigator?.clipboard?.writeText) {
      return;
    }
    try {
      await navigator.clipboard.writeText(text);
      setIsCopied(true);
      window.clearTimeout(timeoutRef.current);
      timeoutRef.current = window.setTimeout(() => setIsCopied(false), 2000);
    } catch {
      // Clipboard access can be denied; there is nothing useful to show.
    }
  };

  return (
    <Button
      aria-label={commonT("copy")}
      className="absolute top-2 right-2 text-muted-foreground hover:text-foreground"
      onClick={handleCopy}
      size="icon-sm"
      title={commonT("copy")}
      type="button"
      variant="ghost"
    >
      {isCopied ? <Check className="size-4" /> : <Copy className="size-4" />}
    </Button>
  );
};
