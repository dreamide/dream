import {
  FolderGit2,
  Grid2x2,
  LaptopMinimal,
  Package,
  Settings2,
  SquareSlash,
  UserRound,
} from "lucide-react";
import { useTranslations } from "next-intl";
import {
  type ChangeEventHandler,
  type KeyboardEventHandler,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import type { AiProvider, ProviderSkill } from "@/types/ide";
import { MaterialFileIcon, MaterialFolderIcon } from "../material-file-icon";
import { projectResourceKey, useProjectResource } from "../project-resources";
import {
  applyComposerEdit,
  buildProjectReferenceIndex,
  type ComposerCatalog,
  type ComposerDraft,
  type ComposerEdit,
  type ComposerEditResult,
  type ComposerMenu,
  type ComposerSegment,
  type ComposerState,
  composerNeedsCommandCatalog,
  composerNeedsSkillCatalog,
  getSkillLabel,
  handleComposerKey,
  MENTION_ICON_SLOT,
  readComposerDraft,
} from "./composer-draft";
import { providerSupportsCommands } from "./provider-commands";
import { providerSupportsSkills } from "./provider-skills";
import { useProviderCommands } from "./use-provider-commands";
import { useProviderSkills } from "./use-provider-skills";

const PROJECT_REFERENCE_FILE_LIMIT = 2500;
const EMPTY_PROJECT_FILES: string[] = [];
const projectReferenceIndexCache = new WeakMap<
  readonly string[],
  ReturnType<typeof buildProjectReferenceIndex>
>();

const getSharedProjectReferenceIndex = (files: readonly string[]) => {
  let cached = projectReferenceIndexCache.get(files);
  if (!cached) {
    cached = buildProjectReferenceIndex(files as string[]);
    projectReferenceIndexCache.set(files, cached);
  }
  return cached;
};

/**
 * The project's files and folders, for the `@` menu: loaded lazily when a
 * mention is opened (or reused from a list the file explorer already read),
 * respecting `ProjectResourcesShown` so background projects do not walk disk.
 */
const useProjectReferenceIndex = (projectPath: string, needed: boolean) => {
  const key = useMemo(
    () =>
      projectResourceKey("projectFiles", projectPath, {
        params: { maxResults: PROJECT_REFERENCE_FILE_LIMIT },
      }),
    [projectPath],
  );
  const resource = useProjectResource(key, { active: needed });
  const files =
    resource.error === undefined
      ? (resource.data?.files ?? EMPTY_PROJECT_FILES)
      : EMPTY_PROJECT_FILES;
  return useMemo(() => getSharedProjectReferenceIndex(files), [files]);
};

const MENTION_CLASS_NAME =
  "text-foreground [-webkit-text-stroke:0.35px_currentColor]";
const MENTION_ICON_CLASS_NAME =
  "absolute left-0.5 top-1/2 size-3.5 -translate-y-1/2";

const MentionIconSlot = ({ children }: { children: ReactNode }) => (
  <span className="relative inline-block text-transparent">
    {MENTION_ICON_SLOT}
    {children}
  </span>
);

const renderSegment = (segment: ComposerSegment) => {
  switch (segment.kind) {
    case "text":
      return (
        <span className="whitespace-pre-wrap" key={`text-${segment.start}`}>
          {segment.text}
        </span>
      );
    case "typed-skill":
      return (
        <span className={MENTION_CLASS_NAME} key={`skill-${segment.start}`}>
          {segment.text}
        </span>
      );
    case "command":
      return (
        <span className={MENTION_CLASS_NAME} key={`command-${segment.start}`}>
          {segment.text}
        </span>
      );
    case "picked-skill":
      return (
        <span
          className={MENTION_CLASS_NAME}
          key={`picked-skill-${segment.start}`}
        >
          <MentionIconSlot>
            <Package
              className={cn(MENTION_ICON_CLASS_NAME, "text-muted-foreground")}
            />
          </MentionIconSlot>
          {segment.label}
        </span>
      );
    case "reference":
      return (
        <span className={MENTION_CLASS_NAME} key={`reference-${segment.start}`}>
          <MentionIconSlot>
            {segment.reference.kind === "folder" ? (
              <MaterialFolderIcon
                className={MENTION_ICON_CLASS_NAME}
                name={segment.reference.name}
              />
            ) : (
              <MaterialFileIcon
                className={MENTION_ICON_CLASS_NAME}
                path={segment.reference.path}
              />
            )}
          </MentionIconSlot>
          {segment.reference.name}
        </span>
      );
  }
};

/** Draws the draft's mentions over the (then transparent) textarea text. */
export const ComposerMentionOverlay = ({
  className,
  segments,
}: {
  className?: string;
  segments: ComposerSegment[];
}) => (
  <div
    aria-hidden="true"
    className={cn(
      "pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words px-3 py-2 text-sm leading-normal",
      className,
    )}
  >
    {segments.map(renderSegment)}
  </div>
);

/** Autocomplete menu for `@` references, `/` commands, and `$` skills. */
export const ComposerMentionMenu = ({
  className,
  listClassName,
  menu,
  onEdit,
}: {
  className?: string;
  listClassName?: string;
  menu: ComposerMenu;
  onEdit: (edit: ComposerEdit) => void;
}) => {
  const skillsT = useTranslations("skills");

  const getSkillBadge = (skill: ProviderSkill) => {
    if (skill.kind === "command") {
      return { icon: Package, label: skillsT("badgeCommand") };
    }
    switch (skill.scope) {
      case "project":
        return { icon: FolderGit2, label: skillsT("scopeProject") };
      case "system":
        return { icon: LaptopMinimal, label: skillsT("scopeSystem") };
      case "plugin":
        return { icon: Grid2x2, label: skillsT("scopePlugin") };
      case "admin":
        return { icon: Settings2, label: skillsT("scopeAdmin") };
      default:
        return { icon: UserRound, label: skillsT("scopeUser") };
    }
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border border-surface-200 bg-background text-foreground shadow-lg dark:border-surface-700",
        className,
      )}
    >
      <div className={cn("max-h-80 overflow-y-auto p-1", listClassName)}>
        {menu.kind === "reference"
          ? menu.items.map((item, index) => (
              <button
                aria-label={`Reference ${item.path}`}
                className={cn(
                  "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-left",
                  index === menu.highlighted
                    ? "bg-surface-100 text-foreground dark:bg-surface-900"
                    : "text-muted-foreground",
                )}
                key={`${item.kind}:${item.path}`}
                onClick={() =>
                  onEdit({ reference: item, type: "pick-reference" })
                }
                onMouseDown={(event) => event.preventDefault()}
                onMouseMove={() => onEdit({ index, type: "highlight" })}
                type="button"
              >
                {item.kind === "folder" ? (
                  <MaterialFolderIcon
                    className="size-4 shrink-0"
                    name={item.name}
                  />
                ) : (
                  <MaterialFileIcon
                    className="size-4 shrink-0"
                    path={item.path}
                  />
                )}
                <span className="min-w-0 flex-1 truncate text-xs">
                  <span className="font-medium text-foreground">
                    {item.name}
                  </span>
                  {item.parentPath ? (
                    <span className="ml-2 truncate text-muted-foreground">
                      {item.parentPath}
                    </span>
                  ) : null}
                </span>
              </button>
            ))
          : menu.kind === "command"
            ? menu.items.map((command, index) => {
                const badge =
                  command.source === "builtin"
                    ? skillsT("badgeBuiltinCommand")
                    : skillsT("badgeCommand");
                return (
                  <button
                    aria-label={`Command ${command.name}`}
                    className={cn(
                      "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-left",
                      index === menu.highlighted
                        ? "bg-surface-100 text-foreground dark:bg-surface-900"
                        : "text-muted-foreground",
                    )}
                    key={command.name}
                    onClick={() => onEdit({ command, type: "pick-command" })}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => onEdit({ index, type: "highlight" })}
                    title={command.description || undefined}
                    type="button"
                  >
                    <SquareSlash
                      aria-label={badge}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    >
                      <title>{badge}</title>
                    </SquareSlash>
                    <span className="min-w-0 flex-1 truncate text-xs">
                      <span className="font-semibold text-foreground">
                        /{command.name}
                      </span>
                      {command.argumentHint ? (
                        <span className="ml-1.5 text-muted-foreground/70">
                          {command.argumentHint}
                        </span>
                      ) : null}
                      {command.description ? (
                        <span className="ml-2 text-muted-foreground">
                          {command.description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })
            : menu.items.map((skill, index) => {
                const badge = getSkillBadge(skill);
                const BadgeIcon = badge.icon;
                const description = skill.shortDescription || skill.description;
                return (
                  <button
                    aria-label={`Skill ${skill.name}`}
                    className={cn(
                      "flex h-8 w-full min-w-0 items-center gap-2.5 rounded-md px-2 text-left",
                      index === menu.highlighted
                        ? "bg-surface-100 text-foreground dark:bg-surface-900"
                        : "text-muted-foreground",
                    )}
                    key={`${skill.source}:${skill.path || skill.name}`}
                    onClick={() => onEdit({ skill, type: "pick-skill" })}
                    onMouseDown={(event) => event.preventDefault()}
                    onMouseMove={() => onEdit({ index, type: "highlight" })}
                    title={skill.path || undefined}
                    type="button"
                  >
                    <BadgeIcon
                      aria-label={badge.label}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    >
                      <title>{badge.label}</title>
                    </BadgeIcon>
                    <span className="min-w-0 flex-1 truncate text-xs">
                      <span className="font-semibold text-foreground">
                        {getSkillLabel(skill)}
                      </span>
                      {description ? (
                        <span className="ml-2 text-muted-foreground">
                          {description}
                        </span>
                      ) : null}
                    </span>
                  </button>
                );
              })}
      </div>
    </div>
  );
};

/** Manages `@`, `/`, and `$` mention editing and autocomplete over a draft. */
export function useComposerMentions({
  draft: value,
  onDraftChange,
  onPromptKeyDown,
  projectPath,
  provider,
  textareaRef,
}: {
  draft: ComposerDraft;
  onDraftChange: (draft: ComposerDraft) => void;
  onPromptKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  projectPath: string;
  provider: AiProvider;
  textareaRef: RefObject<HTMLTextAreaElement | null>;
}) {
  // The draft is the caller's (text and picked references); only the token
  // at the caret, which means nothing once the editor is gone, is here.
  const [token, setToken] = useState<ComposerState["token"]>(null);
  const draft = useMemo<ComposerState>(
    () => ({ references: value.references, text: value.text, token }),
    [token, value],
  );

  const skillsSupported = providerSupportsSkills(provider);
  const { skills } = useProviderSkills({
    enabled: composerNeedsSkillCatalog(draft, skillsSupported),
    projectPath,
    provider,
  });
  const commandsSupported = providerSupportsCommands(provider);
  const { commands } = useProviderCommands({
    enabled: composerNeedsCommandCatalog(draft, commandsSupported),
    projectPath,
    provider,
  });
  const projectReferences = useProjectReferenceIndex(
    projectPath,
    draft.token?.kind === "reference",
  );
  const catalog = useMemo<ComposerCatalog>(
    () => ({
      commands,
      commandsSupported,
      projectReferences,
      skills,
      skillsSupported,
    }),
    [commands, commandsSupported, projectReferences, skills, skillsSupported],
  );
  const view = useMemo(
    () => readComposerDraft(draft, catalog),
    [catalog, draft],
  );

  // Emptied from outside (sent, or replaced by history): no token is open.
  useEffect(() => {
    if (value.text === "") {
      setToken(null);
    }
  }, [value.text]);

  const commit = useCallback(
    ({ caret, state }: ComposerEditResult) => {
      if (state.text !== value.text || state.references !== value.references) {
        onDraftChange({ references: state.references, text: state.text });
      }
      setToken(state.token);
      if (caret !== undefined) {
        requestAnimationFrame(() => {
          textareaRef.current?.focus();
          textareaRef.current?.setSelectionRange(caret, caret);
        });
      }
    },
    [onDraftChange, textareaRef, value],
  );

  const edit = useCallback(
    (composerEdit: ComposerEdit) =>
      commit(applyComposerEdit(draft, composerEdit, catalog)),
    [catalog, commit, draft],
  );

  const handlePromptChange: ChangeEventHandler<HTMLTextAreaElement> =
    useCallback(
      (event) =>
        edit({
          caret: event.currentTarget.selectionStart,
          text: event.currentTarget.value,
          type: "input",
        }),
      [edit],
    );

  // Reads the textarea's own value: a select event can arrive before the
  // parent's new text has rendered.
  const handleCaretMove = useCallback(
    ({ currentTarget }: { currentTarget: HTMLTextAreaElement }) =>
      edit(
        currentTarget.value === draft.text
          ? { caret: currentTarget.selectionStart, type: "caret" }
          : {
              caret: currentTarget.selectionStart,
              text: currentTarget.value,
              type: "input",
            },
      ),
    [draft.text, edit],
  );

  const handlePromptKeyDown: KeyboardEventHandler<HTMLTextAreaElement> =
    useCallback(
      (event) => {
        const result = handleComposerKey(
          draft,
          {
            key: event.key,
            selectionEnd: event.currentTarget.selectionEnd,
            selectionStart: event.currentTarget.selectionStart,
          },
          catalog,
        );
        if (result) {
          event.preventDefault();
          if (event.key === "Escape") {
            // Dismiss the mention menu without closing an enclosing dialog.
            event.stopPropagation();
          }
          commit(result);
          return;
        }
        onPromptKeyDown?.(event);
      },
      [catalog, commit, draft, onPromptKeyDown],
    );

  const clearToken = useCallback(() => setToken(null), []);

  return {
    clearToken,
    draft,
    edit,
    handleCaretMove,
    handlePromptChange,
    handlePromptKeyDown,
    menu: view.menu,
    view,
  };
}

/**
 * Form-styled textarea with `@` file mentions, `/` commands, and `$` skills.
 * Scrolls the textarea and overlay together so mention icons stay aligned.
 */
export function MentionPromptTextarea({
  autoFocus = false,
  className,
  disabled = false,
  draft,
  id,
  name,
  onDraftChange,
  onKeyDown,
  placeholder,
  projectPath,
  provider,
}: {
  autoFocus?: boolean;
  className?: string;
  disabled?: boolean;
  draft: ComposerDraft;
  id?: string;
  name?: string;
  onDraftChange: (draft: ComposerDraft) => void;
  onKeyDown?: KeyboardEventHandler<HTMLTextAreaElement>;
  placeholder?: string;
  projectPath: string;
  provider: AiProvider;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const {
    edit,
    handleCaretMove,
    handlePromptChange,
    handlePromptKeyDown,
    menu,
    view,
  } = useComposerMentions({
    draft,
    onDraftChange,
    onPromptKeyDown: onKeyDown,
    projectPath,
    provider,
    textareaRef,
  });

  useEffect(() => {
    if (!autoFocus) return;
    const input = textareaRef.current;
    if (!input) return;
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }, [autoFocus]);

  return (
    <div className="relative">
      <div
        className={cn(
          "max-h-[35vh] overflow-y-auto rounded-md border border-input bg-surface-50 shadow-xs transition-[color,box-shadow] dark:bg-surface-900",
          disabled && "cursor-not-allowed opacity-50",
          className,
        )}
      >
        <div className="relative min-h-28">
          {view.hasMentions ? (
            <ComposerMentionOverlay
              className="px-2.5 py-2 text-sm leading-normal"
              segments={view.segments}
            />
          ) : null}
          <textarea
            className={cn(
              "block field-sizing-content min-h-28 w-full resize-none overflow-hidden border-0 bg-transparent px-2.5 py-2 text-sm leading-normal shadow-none outline-none caret-foreground placeholder:text-muted-foreground disabled:cursor-not-allowed",
              view.hasMentions &&
                "text-transparent placeholder:text-muted-foreground selection:text-transparent",
            )}
            disabled={disabled}
            id={id}
            name={name}
            onChange={handlePromptChange}
            onClick={handleCaretMove}
            onKeyDown={handlePromptKeyDown}
            onSelect={handleCaretMove}
            placeholder={placeholder}
            ref={textareaRef}
            value={draft.text}
          />
        </div>
      </div>
      {menu ? (
        <ComposerMentionMenu
          className="absolute inset-x-0 top-full z-20 mt-1"
          listClassName="max-h-56"
          menu={menu}
          onEdit={edit}
        />
      ) : null}
    </div>
  );
}
