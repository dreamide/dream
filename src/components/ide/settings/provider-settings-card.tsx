import { CircleArrowUp, RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useLayoutEffect, useMemo, useRef } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { extractCliVersion } from "@/lib/cli-version";
import { isProviderEnabled } from "@/lib/ide-defaults";
import type { ModelOption } from "@/lib/models";
import {
  DEFAULT_OPENCODE_MODEL_GROUP,
  getOpenCodeModelName,
  groupOpenCodeModels,
} from "@/lib/opencode-model-groups";
import { cn } from "@/lib/utils";
import type { AiProvider, AppSettings } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { PROVIDER_PRESENTATION } from "../provider-presentation";
import { toggleProviderModelInSettings } from "../store/provider-model-state";
import { useHostReadOnly } from "./host-scope";

const ModelList = ({
  models,
  selected,
  onSelectedChange,
  showGroup = true,
}: {
  models: ModelOption[];
  selected: boolean;
  onSelectedChange: (modelId: string, selected: boolean) => void;
  showGroup?: boolean;
}) => {
  const readOnly = useHostReadOnly();
  return models.map((model) => (
    <Label
      key={model.id}
      className="cursor-pointer justify-between gap-3 has-data-disabled:cursor-not-allowed rounded-md px-3 py-2.5 font-normal hover:bg-muted"
    >
      <span className="truncate leading-5" title={model.label}>
        {showGroup ? model.label : getOpenCodeModelName(model)}
      </span>
      <Switch
        aria-label={model.label}
        checked={selected}
        className="cursor-pointer"
        data-model-id={model.id}
        disabled={readOnly}
        onCheckedChange={(checked) => onSelectedChange(model.id, checked)}
      />
    </Label>
  ));
};

/** Models in tabs by the provider part of their ids (OpenCode's). */
const GroupedModelList = ({
  group,
  models,
  onGroupChange,
  onSelectedChange,
}: {
  models: ModelOption[];
  onSelectedChange: (modelId: string, selected: boolean) => void;
  group: string | undefined;
  onGroupChange: (group: string) => void;
}) => {
  const groups = useMemo(() => groupOpenCodeModels(models), [models]);
  const chosenGroup = group ?? DEFAULT_OPENCODE_MODEL_GROUP;
  // Fall back to the first tab when the chosen provider is not offered.
  const activeGroup = groups.some((item) => item.id === chosenGroup)
    ? chosenGroup
    : (groups[0]?.id ?? DEFAULT_OPENCODE_MODEL_GROUP);

  return (
    <Tabs
      onValueChange={(value) => onGroupChange(String(value))}
      value={activeGroup}
    >
      <div className="sticky top-0 z-10 overflow-x-auto bg-white px-2 py-1 dark:bg-surface-950">
        <TabsList>
          {groups.map((item) => (
            <TabsTrigger key={item.id} value={item.id}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {groups.map((item) => (
        <TabsContent key={item.id} value={item.id}>
          <ModelList
            models={item.models}
            onSelectedChange={onSelectedChange}
            selected={false}
            showGroup={false}
          />
        </TabsContent>
      ))}
    </Tabs>
  );
};

export const ProviderSettingsCard = ({
  selectedModels,
  setSettings,
  modelGroup,
  onModelGroupChange,
  onUpgrade,
  updateVersion,
  provider,
}: {
  selectedModels: ModelOption[];
  setSettings: (change: (prev: AppSettings) => AppSettings) => void;
  /** The model tab chosen on a card that groups its models. */
  modelGroup?: string;
  onModelGroupChange: (group: string) => void;
  onUpgrade: () => void;
  updateVersion: string | null | undefined;
  provider: AiProvider;
}) => {
  const readOnly = useHostReadOnly();
  const settingsT = useTranslations("settings");
  const uiT = useTranslations("ui");
  const { groupsModels, label, runtimeLabel } = PROVIDER_PRESENTATION[provider];
  const settings = useIdeStore((s) => s.settings);
  const state = useIdeStore((s) => s.providerModels[provider]);
  const upgrading = useIdeStore((s) => s.cliUpgrades[provider] === true);
  const refreshProviderModels = useIdeStore((s) => s.refreshProviderModels);

  const availableModels = useMemo(() => {
    const selectedIds = new Set(selectedModels.map((model) => model.id));
    return state.models.filter((model) => !selectedIds.has(model.id));
  }, [selectedModels, state.models]);

  const setEnabled = (enabled: boolean) =>
    setSettings((previous) => {
      const disabledProviders = (previous.disabledProviders ?? []).filter(
        (item) => item !== provider,
      );
      return {
        ...previous,
        disabledProviders: enabled
          ? disabledProviders
          : [...disabledProviders, provider],
      };
    });
  // Moving a switch between groups remounts it. Keep keyboard focus on
  // the model, or on the active tab if the model moved to another tab.
  const listRef = useRef<HTMLDivElement>(null);
  const pendingFocus = useRef<{ id: string; preventScroll: boolean } | null>(
    null,
  );
  useLayoutEffect(() => {
    if (!pendingFocus.current || !listRef.current) return;
    const { id, preventScroll } = pendingFocus.current;
    pendingFocus.current = null;
    const target =
      listRef.current.querySelector<HTMLElement>(
        `[data-model-id="${CSS.escape(id)}"]`,
      ) ??
      listRef.current.querySelector<HTMLElement>(
        '[role="tab"][aria-selected="true"]',
      );
    target?.focus({ preventScroll });
  });
  const toggleModel = (modelId: string, selected: boolean) => {
    const active = document.activeElement;
    if (active instanceof HTMLElement && active.dataset.modelId === modelId) {
      pendingFocus.current = {
        id: modelId,
        preventScroll: !active.matches(":focus-visible"),
      };
    }
    setSettings((previous) =>
      toggleProviderModelInSettings(previous, provider, modelId, selected),
    );
  };
  const refreshLabel = settingsT("refreshProvider", { provider: label });
  const enabled = isProviderEnabled(provider, settings);

  const { installed, loading, version } = state;
  const displayVersion = extractCliVersion(version);
  const statusMessage = state.error
    ? uiT("unableToFetchModels")
    : !loading && !installed
      ? uiT("cliNotDetected")
      : null;

  return (
    <section
      aria-label={label}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-surface-200 border-b px-5 py-4 dark:border-surface-800">
        <div className="min-w-0 space-y-1">
          <h4 className="font-medium text-sm">{label}</h4>
          <div className="flex flex-wrap items-center gap-2 text-muted-foreground text-xs">
            {runtimeLabel}
            {displayVersion ? (
              <span className="rounded-full border border-surface-200 dark:border-surface-800 bg-surface-50 dark:bg-surface-900 px-2 py-0.5 font-mono text-[11px] text-muted-foreground leading-none">
                {displayVersion}
              </span>
            ) : null}
            {updateVersion ? (
              <Button
                className={cn(
                  "cursor-pointer border-primary-border hover:border-primary hover:bg-primary-surface",
                  upgrading && "disabled:opacity-100",
                )}
                disabled={upgrading || readOnly}
                onClick={onUpgrade}
                size={upgrading ? "icon-xs" : "xs"}
                type="button"
                variant="accent-subtle"
              >
                {upgrading ? (
                  <Spinner className="size-3" />
                ) : (
                  <>
                    <CircleArrowUp aria-hidden="true" />
                    {uiT("cliUpdateAvailable", { version: updateVersion })}
                  </>
                )}
              </Button>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {loading ? (
            <Spinner className="m-1 size-3.5" />
          ) : enabled ? (
            <Button
              aria-label={refreshLabel}
              onClick={() =>
                void refreshProviderModels({ force: true, provider })
              }
              size="icon-xs"
              title={refreshLabel}
              type="button"
              variant="ghost"
            >
              <RotateCw className="size-3.5" />
            </Button>
          ) : null}
          <Switch
            aria-label={uiT("enableProvider", { provider: label })}
            checked={enabled}
            disabled={readOnly}
            onCheckedChange={setEnabled}
            title={uiT("enableProvider", { provider: label })}
          />
        </div>
      </div>
      <div
        ref={listRef}
        className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-2 py-3"
      >
        {!enabled ? (
          <div className="flex justify-center py-5">
            <Button
              variant="outline"
              size="sm"
              disabled={readOnly}
              onClick={() => setEnabled(true)}
            >
              {uiT("enableProvider", { provider: label })}
            </Button>
          </div>
        ) : statusMessage ? (
          <p className="mx-3 rounded-md border border-destructive-border bg-destructive-surface px-3 py-2 text-destructive text-sm dark:border-destructive-border-strong dark:text-destructive-muted">
            {statusMessage}
          </p>
        ) : null}
        {enabled && installed && (
          <>
            {selectedModels.length > 0 && (
              <div>
                <h5 className="px-3 py-1.5 font-medium text-muted-foreground text-xs">
                  {settingsT("selectedModels")}
                </h5>
                <ModelList
                  models={selectedModels}
                  selected
                  onSelectedChange={toggleModel}
                />
              </div>
            )}
            {availableModels.length > 0 ? (
              <div>
                <h5 className="px-3 py-1.5 font-medium text-muted-foreground text-xs">
                  {settingsT("availableModels")}
                </h5>
                {groupsModels ? (
                  <GroupedModelList
                    group={modelGroup}
                    models={availableModels}
                    onGroupChange={onModelGroupChange}
                    onSelectedChange={toggleModel}
                  />
                ) : (
                  <ModelList
                    models={availableModels}
                    selected={false}
                    onSelectedChange={toggleModel}
                  />
                )}
              </div>
            ) : state.models.length === 0 && !loading && !state.error ? (
              <p className="px-3 py-1.5 text-muted-foreground text-sm">
                {settingsT(groupsModels ? "noOpenCodeModels" : "noCliModels")}
              </p>
            ) : null}
          </>
        )}
      </div>
    </section>
  );
};
