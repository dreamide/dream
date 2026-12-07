import { getProjectHostId } from "@dream/protocol/catalog-entries.js";
import { FolderOpen, Package, Plus, RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useMemo, useRef, useState } from "react";
import { MessageResponse } from "@/components/ai-elements/message";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { SearchInput } from "@/components/ui/search-input";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { AiProvider, ProviderSkill } from "@/types/ide";
import { useProviderSkills } from "../chat/use-provider-skills";
import { PROVIDER_PRESENTATION, ProviderIcon } from "../provider-presentation";
import { useOpenLocalPath } from "../ssh/use-open-local-path";
import { ClaudeSkillLinksPanel } from "./claude-skill-links-panel";
import { CreateSkillDialog } from "./create-skill-dialog";
import {
  readSkillFileRequest,
  SKILL_TOGGLE_PROVIDERS,
  type SkillFileContents,
  setSkillEnabledRequest,
} from "./skills-api";

const SKILL_PROVIDERS: AiProvider[] = [
  "anthropic",
  "openai",
  "opencode",
  "grok",
  "antigravity",
];

const skillKey = (skill: ProviderSkill) =>
  `${skill.source}:${skill.path || skill.name}`;

/**
 * Settings > Skills: the personal, plugin and built-in skills each agent CLI
 * loads on the home Host, read the way that CLI reads it. Project skills
 * belong to a project and show in its composer, not here. Skills live on
 * disk (or in the provider's own config), so this page lists and scaffolds
 * them rather than storing them.
 */
export const SkillsSettingsSection = () => {
  const t = useTranslations("skills");
  const [provider, setProvider] = useState<AiProvider>("anthropic");
  const [pendingToggle, setPendingToggle] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    contents: SkillFileContents | null;
    error: string | null;
    path: string;
  } | null>(null);
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const listScrollRef = useRef<HTMLDivElement>(null);
  const detailScrollRef = useRef<HTMLDivElement>(null);

  const hostId = getProjectHostId(null);
  const openLocalPath = useOpenLocalPath();

  const { skills, errors, isLoading, refresh } = useProviderSkills({
    provider,
    hostId,
    projectPath: "",
    enabled: true,
  });

  const normalizedQuery = query.trim().toLowerCase();
  const filteredSkills = useMemo(() => {
    if (!normalizedQuery) {
      return skills;
    }
    return skills.filter(
      (skill) =>
        skill.name.toLowerCase().includes(normalizedQuery) ||
        (skill.displayName?.toLowerCase().includes(normalizedQuery) ?? false) ||
        skill.description.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery, skills]);

  const selectedSkill =
    filteredSkills.find((skill) => skillKey(skill) === selectedKey) ??
    filteredSkills[0] ??
    null;
  const selectedSkillKey = selectedSkill ? skillKey(selectedSkill) : null;

  // Reset the detail pane scroll position when switching skills so each skill
  // opens at its summary instead of inheriting the previous scroll offset.
  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll on selection change
  useEffect(() => {
    detailScrollRef.current?.scrollTo({ top: 0 });
  }, [selectedSkillKey]);

  // Load the selected skill's SKILL.md for the preview pane.
  const selectedPath = selectedSkill?.path ?? "";
  useEffect(() => {
    if (!selectedPath) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setPreview({ contents: null, error: null, path: selectedPath });
    readSkillFileRequest(
      {
        path: selectedPath,
        provider,
      },
      hostId,
    )
      .then((contents) => {
        if (!cancelled) {
          setPreview({ contents, error: null, path: selectedPath });
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setPreview({
            contents: null,
            error: error instanceof Error ? error.message : t("previewFailed"),
            path: selectedPath,
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [hostId, provider, selectedPath, t]);

  const grouped = useMemo(() => {
    const groups = new Map<string, ProviderSkill[]>();
    for (const skill of filteredSkills) {
      const list = groups.get(skill.scope) ?? [];
      list.push(skill);
      groups.set(skill.scope, list);
    }
    const order = ["project", "user", "plugin", "admin", "system"];
    return order
      .filter((scope) => groups.has(scope))
      .map((scope) => ({ scope, skills: groups.get(scope) ?? [] }));
  }, [filteredSkills]);

  const scopeLabel = (scope: string) => {
    switch (scope) {
      case "project":
        return t("scopeProject");
      case "system":
        return t("scopeSystem");
      case "plugin":
        return t("scopePlugin");
      case "admin":
        return t("scopeAdmin");
      default:
        return t("scopeUser");
    }
  };

  const canToggle = SKILL_TOGGLE_PROVIDERS.includes(provider);

  const handleToggle = async (skill: ProviderSkill, enabled: boolean) => {
    const key = skillKey(skill);
    setPendingToggle(key);
    setActionError(null);
    try {
      await setSkillEnabledRequest(
        {
          enabled,
          name: skill.name,
          path: skill.path || undefined,
          provider,
        },
        hostId,
      );
    } catch (error) {
      setActionError(
        error instanceof Error ? error.message : t("updateFailed"),
      );
    } finally {
      setPendingToggle(null);
    }
  };

  const openFolder = (skill: ProviderSkill) => {
    const target = skill.directory || skill.path;
    if (target) {
      openLocalPath(target, null);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <h3 className="font-medium text-base">{t("title")}</h3>
          <p className="text-muted-foreground text-sm">{t("description")}</p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            disabled={isLoading}
            onClick={() => {
              setActionError(null);
              void refresh();
            }}
            size="sm"
            type="button"
            variant="outline"
          >
            {isLoading ? (
              <Spinner className="size-4" />
            ) : (
              <RotateCw className="size-4" />
            )}
            {t("refresh")}
          </Button>
          <Button
            onClick={() => setShowCreateDialog(true)}
            size="sm"
            type="button"
          >
            <Plus className="size-4" />
            {t("newSkill")}
          </Button>
        </div>
      </div>

      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <Tabs
          onValueChange={(value) => {
            if (typeof value === "string") {
              setProvider(value as AiProvider);
              setSelectedKey(null);
              setQuery("");
              setActionError(null);
              setPreview(null);
              listScrollRef.current?.scrollTo({ top: 0 });
            }
          }}
          value={provider}
        >
          <TabsList>
            {SKILL_PROVIDERS.map((item) => (
              <TabsTrigger key={item} value={item}>
                <span className="flex items-center gap-1.5">
                  <ProviderIcon className="size-3.5" provider={item} />
                  {PROVIDER_PRESENTATION[item].runtimeLabel}
                </span>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
      </div>

      {provider === "anthropic" ? (
        <div className="shrink-0">
          <ClaudeSkillLinksPanel hostId={hostId} />
        </div>
      ) : null}

      {errors.length > 0 ? (
        <div className="shrink-0 rounded-md border border-warning/40 bg-warning/10 p-3 text-xs">
          {errors.map((error) => (
            <p key={error}>{error}</p>
          ))}
        </div>
      ) : null}
      {actionError ? (
        <p className="shrink-0 text-destructive text-sm" role="alert">
          {actionError}
        </p>
      ) : null}

      {skills.length === 0 ? (
        <div className="flex min-h-[200px] flex-1 items-center justify-center rounded-lg border border-dashed border-surface-200 p-4 text-center dark:border-surface-800">
          <p className="text-muted-foreground text-sm">
            {isLoading ? t("loading") : t("empty")}
          </p>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 overflow-hidden rounded-lg border border-surface-200 bg-white dark:border-surface-800 dark:bg-surface-950">
          {/* Independent list and detail panes fit the remaining viewport height
              so scrolling the skill list never drags the detail pane with it. */}
          <div className="flex min-h-0 w-64 shrink-0 flex-col border-r border-surface-200 lg:w-72 dark:border-surface-800">
            <div className="shrink-0 border-b border-surface-200 p-2 dark:border-surface-800">
              <SearchInput
                className="w-full"
                clearLabel={t("clearSearch")}
                onValueChange={(value) => {
                  setQuery(value);
                  listScrollRef.current?.scrollTo({ top: 0 });
                }}
                placeholder={t("searchPlaceholder")}
                value={query}
              />
            </div>
            <div
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-2"
              ref={listScrollRef}
            >
              {grouped.length === 0 ? (
                <p className="px-3 py-8 text-center text-muted-foreground text-xs">
                  {t("noResults")}
                </p>
              ) : (
                grouped.map((group) => (
                  <div className="mt-2 first:mt-0" key={group.scope}>
                    <div className="-mx-2 sticky top-0 z-10 flex items-center justify-between bg-white/95 px-4 py-1.5 backdrop-blur-xs dark:bg-surface-950/95">
                      <span className="font-medium text-[11px] text-muted-foreground uppercase tracking-wide">
                        {scopeLabel(group.scope)}
                      </span>
                      <span className="font-mono text-[11px] text-muted-foreground/75">
                        {group.skills.length}
                      </span>
                    </div>
                    <ul className="space-y-0.5">
                      {group.skills.map((skill) => {
                        const key = skillKey(skill);
                        const isSelected = key === selectedSkillKey;
                        return (
                          <li
                            className={cn(
                              "flex items-center gap-1 rounded-md pr-2 transition-colors",
                              isSelected
                                ? "bg-muted text-foreground"
                                : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                              !skill.enabled && "opacity-60",
                            )}
                            key={key}
                          >
                            <button
                              aria-current={isSelected ? "true" : undefined}
                              className="flex min-w-0 flex-1 items-center gap-2 px-2.5 py-1.5 text-left text-sm outline-none focus-visible:underline"
                              onClick={() => setSelectedKey(key)}
                              title={skill.path}
                              type="button"
                            >
                              <Package
                                className={cn(
                                  "size-3.5 shrink-0",
                                  isSelected
                                    ? "text-info-foreground"
                                    : "text-muted-foreground/80",
                                )}
                              />
                              <span className="min-w-0 flex-1 truncate">
                                <span
                                  className={cn(
                                    isSelected ? "font-medium" : "font-normal",
                                  )}
                                >
                                  {skill.name}
                                </span>
                                {skill.kind === "command" ? (
                                  <span className="ml-1.5 text-muted-foreground text-xs">
                                    {t("command")}
                                  </span>
                                ) : null}
                              </span>
                            </button>
                            {canToggle && skill.scope !== "system" ? (
                              <Switch
                                aria-label={t("enabled")}
                                checked={skill.enabled}
                                disabled={pendingToggle === key}
                                onCheckedChange={(checked) =>
                                  void handleToggle(skill, checked)
                                }
                              />
                            ) : null}
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                ))
              )}
            </div>
          </div>

          <div className="flex min-h-0 min-w-0 flex-1 flex-col">
            {selectedSkill ? (
              <>
                <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-surface-200 px-5 py-3 dark:border-surface-800">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <h4 className="font-semibold text-sm">
                      {selectedSkill.displayName || selectedSkill.name}
                    </h4>
                    {selectedSkill.displayName &&
                    selectedSkill.displayName !== selectedSkill.name ? (
                      <span className="font-mono text-muted-foreground text-xs">
                        {selectedSkill.name}
                      </span>
                    ) : null}
                    <Badge variant="outline">
                      {scopeLabel(selectedSkill.scope)}
                    </Badge>
                    {selectedSkill.readByPath ? (
                      <Badge title={t("readByPathHelp")} variant="outline">
                        {t("readByPath")}
                      </Badge>
                    ) : null}
                    {selectedSkill.userInvocationOnly ? (
                      <Badge variant="outline">{t("userInvocationOnly")}</Badge>
                    ) : null}
                    {!selectedSkill.enabled ? (
                      <Badge variant="outline">{t("disabled")}</Badge>
                    ) : null}
                  </div>
                  {selectedSkill.directory ? (
                    <Button
                      onClick={() => openFolder(selectedSkill)}
                      size="sm"
                      type="button"
                      variant="outline"
                    >
                      <FolderOpen className="size-4" />
                      {t("openFolder")}
                    </Button>
                  ) : null}
                </div>

                <div
                  className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 py-4"
                  ref={detailScrollRef}
                >
                  <div className="space-y-1.5">
                    <p className="text-muted-foreground text-sm">
                      {selectedSkill.description || t("noDescription")}
                    </p>
                    <p className="text-muted-foreground text-xs">
                      {t("usageHint", { mention: `$${selectedSkill.name}` })}
                    </p>
                  </div>

                  <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-md border border-surface-200 bg-surface-50/70 px-3.5 py-2.5 text-xs dark:border-surface-800 dark:bg-surface-900/50">
                    <dt className="text-muted-foreground">
                      {t("sourceLabel")}
                    </dt>
                    <dd className="font-mono">{selectedSkill.source}</dd>
                    {selectedSkill.pluginId ? (
                      <>
                        <dt className="text-muted-foreground">
                          {t("scopePlugin")}
                        </dt>
                        <dd className="font-mono">{selectedSkill.pluginId}</dd>
                      </>
                    ) : null}
                    {selectedSkill.path ? (
                      <>
                        <dt className="text-muted-foreground">
                          {t("pathLabel")}
                        </dt>
                        <dd className="break-all font-mono">
                          {selectedSkill.path}
                        </dd>
                      </>
                    ) : null}
                    {selectedSkill.argumentHint ? (
                      <>
                        <dt className="text-muted-foreground">
                          {t("argumentsLabel")}
                        </dt>
                        <dd className="font-mono">
                          {selectedSkill.argumentHint}
                        </dd>
                      </>
                    ) : null}
                  </dl>

                  {selectedSkill.path ? (
                    <div className="space-y-2 border-t border-surface-200 pt-4 dark:border-surface-800">
                      <p className="font-medium font-mono text-muted-foreground text-xs">
                        {selectedSkill.path.split(/[\\/]/).pop()}
                      </p>
                      {preview?.path === selectedPath && preview.contents ? (
                        <div className="min-w-0 overflow-x-auto rounded-md border border-surface-200 bg-surface-50 p-4 text-sm dark:border-surface-800 dark:bg-surface-900">
                          <MessageResponse>
                            {preview.contents.body}
                          </MessageResponse>
                        </div>
                      ) : preview?.path === selectedPath && preview.error ? (
                        <p className="text-destructive text-xs">
                          {preview.error}
                        </p>
                      ) : (
                        <p className="flex items-center gap-2 text-muted-foreground text-xs">
                          <Spinner className="size-3.5" />
                          {t("previewLoading")}
                        </p>
                      )}
                    </div>
                  ) : null}
                </div>
              </>
            ) : (
              <div className="flex flex-1 items-center justify-center p-6 text-center">
                <p className="text-muted-foreground text-sm">
                  {t("noResults")}
                </p>
              </div>
            )}
          </div>
        </div>
      )}

      {showCreateDialog ? (
        <CreateSkillDialog
          onClose={() => setShowCreateDialog(false)}
          hostId={hostId}
          projectPath={null}
        />
      ) : null}
    </div>
  );
};
