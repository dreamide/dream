import { RotateCw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { isProviderEnabled } from "@/lib/ide-defaults";
import type { ModelOption } from "@/lib/models";
import {
  DEFAULT_OPENCODE_MODEL_GROUP,
  getOpenCodeModelName,
  groupOpenCodeModels,
} from "@/lib/opencode-model-groups";
import type { AiProvider, AppSettings } from "@/types/ide";
import { useIdeStore } from "../ide-store";
import { PROVIDER_PRESENTATION } from "../provider-presentation";
import { providersForHost, settingsForHost } from "../store/host-preferences";
import { toggleProviderModelInSettings } from "../store/provider-model-state";
import { ProviderModelRow, ProviderStatusCard } from "./settings-shared";

const ModelBadges = ({
  models,
  grouped,
}: {
  models: ModelOption[];
  grouped: boolean;
}) => {
  const groups = grouped
    ? groupOpenCodeModels(models)
    : [{ id: "models", label: null, models }];

  return (
    <div className="mt-3 space-y-3">
      {groups.map((group) => (
        <div key={group.id}>
          {group.label && (
            <h4 className="mb-1.5 font-medium text-muted-foreground text-xs">
              {group.id === "opencode-go" ? "Opencode GO" : group.label}
            </h4>
          )}
          <div className="flex flex-wrap gap-1.5">
            {group.models.map((model) => (
              <Badge key={model.id} variant="secondary" className="max-w-full">
                <span className="truncate" title={model.label}>
                  {grouped ? getOpenCodeModelName(model) : model.label}
                </span>
              </Badge>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
};

type ModelListProps = {
  models: ModelOption[];
  onSelectedChange: (modelId: string, selected: boolean) => void;
  selectedModelIds: ReadonlySet<string>;
};

const ModelList = ({
  models,
  onSelectedChange,
  selectedModelIds,
}: ModelListProps) => {
  const settingsT = useTranslations("settings");

  if (models.length === 0) {
    return (
      <p className="px-2 py-1.5 text-muted-foreground text-sm">
        {settingsT("noCliModels")}
      </p>
    );
  }

  return models.map((model) => (
    <ProviderModelRow
      key={model.id}
      label={model.label}
      onSelectedChange={(selected) => onSelectedChange(model.id, selected)}
      selected={selectedModelIds.has(model.id)}
    />
  ));
};

/** Models in tabs by the provider part of their ids (OpenCode's). */
const GroupedModelList = ({
  group,
  models,
  onGroupChange,
  onSelectedChange,
  selectedModelIds,
}: ModelListProps & {
  group: string | undefined;
  onGroupChange: (group: string) => void;
}) => {
  const settingsT = useTranslations("settings");
  const groups = useMemo(() => groupOpenCodeModels(models), [models]);
  const chosenGroup = group ?? DEFAULT_OPENCODE_MODEL_GROUP;
  // Fall back to the first tab when the chosen provider is not offered.
  const activeGroup = groups.some((item) => item.id === chosenGroup)
    ? chosenGroup
    : (groups[0]?.id ?? DEFAULT_OPENCODE_MODEL_GROUP);

  if (groups.length === 0) {
    return (
      <p className="px-2 py-1.5 text-muted-foreground text-sm">
        {settingsT("noOpenCodeModels")}
      </p>
    );
  }

  return (
    <Tabs
      onValueChange={(value) => onGroupChange(String(value))}
      value={activeGroup}
    >
      {/* Stays in view while the model list scrolls. */}
      <div className="sticky top-0 z-20 -mx-1 -mt-1 overflow-x-auto bg-white px-1 pt-1 pb-1 dark:bg-surface-950">
        <TabsList>
          {groups.map((item) => (
            <TabsTrigger key={item.id} value={item.id}>
              {item.label}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {groups.map((item) => (
        <TabsContent className="space-y-1" key={item.id} value={item.id}>
          {item.models.map((model) => (
            <ProviderModelRow
              key={model.id}
              label={getOpenCodeModelName(model)}
              onSelectedChange={(selected) =>
                onSelectedChange(model.id, selected)
              }
              selected={selectedModelIds.has(model.id)}
            />
          ))}
        </TabsContent>
      ))}
    </Tabs>
  );
};

/**
 * A Provider's card in Settings > Providers: its CLI's status and version,
 * refresh, enable and upgrade, and the models it lists to pick from. What
 * differs between Providers is read from its presentation row.
 */
export const ProviderSettingsCard = ({
  hostId,
  selectedModels,
  setSettings,
  modelGroup,
  onModelGroupChange,
  provider,
}: {
  hostId: string;
  selectedModels: ModelOption[];
  setSettings: (change: (prev: AppSettings) => AppSettings) => void;
  /** The model tab chosen on a card that groups its models. */
  modelGroup?: string;
  onModelGroupChange: (group: string) => void;
  provider: AiProvider;
}) => {
  const settingsT = useTranslations("settings");
  const uiT = useTranslations("ui");
  const { cardMark, groupsModels, Icon, label, runtimeLabel } =
    PROVIDER_PRESENTATION[provider];
  const settings = useIdeStore((s) => settingsForHost(s, hostId));
  const state = useIdeStore(
    (s) => providersForHost(s, hostId).providerModels[provider],
  );
  const latestVersion = useIdeStore(
    (s) => providersForHost(s, hostId).cliLatestVersions[provider],
  );
  const upgrading = useIdeStore(
    (s) => providersForHost(s, hostId).cliUpgrades[provider] === true,
  );
  const refreshProviderModels = useIdeStore((s) => s.refreshProviderModels);
  const upgradeCli = useIdeStore((s) => s.upgradeCli);

  const selectedModelIds = useMemo(
    () => new Set(selectedModels.map((model) => model.id)),
    [selectedModels],
  );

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
  const toggleModel = (modelId: string, selected: boolean) =>
    setSettings((previous) =>
      toggleProviderModelInSettings(previous, provider, modelId, selected),
    );
  const refreshLabel = settingsT("refreshProvider", { provider: label });
  const enabled = isProviderEnabled(provider, settings);

  return (
    <ProviderStatusCard
      action={
        // A disabled provider's models are not offered, so nothing to refresh.
        enabled ? (
          <Button
            aria-label={refreshLabel}
            disabled={state.loading}
            onClick={() => {
              void refreshProviderModels({ force: true, provider, hostId });
            }}
            size="icon-xs"
            title={refreshLabel}
            type="button"
            variant="ghost"
          >
            <RotateCw className="size-3.5" />
          </Button>
        ) : null
      }
      enabled={enabled}
      error={state.error ? uiT("unableToFetchModels") : null}
      icon={
        "iconClassName" in cardMark ? (
          <Icon
            aria-hidden="true"
            className={cardMark.iconClassName}
            role="presentation"
          />
        ) : undefined
      }
      installed={state.installed}
      label={label}
      logoSrc={"logoSrc" in cardMark ? cardMark.logoSrc : undefined}
      loading={state.loading}
      onEnabledChange={setEnabled}
      runtimeLabel={runtimeLabel}
      summary={
        selectedModels.length > 0 ? (
          <ModelBadges models={selectedModels} grouped={groupsModels} />
        ) : null
      }
      latestVersion={latestVersion}
      onUpgrade={() => upgradeCli(provider, hostId)}
      upgrading={upgrading}
      version={state.version}
    >
      <div className="space-y-1 rounded-md p-1">
        {groupsModels ? (
          <GroupedModelList
            group={modelGroup}
            models={state.models}
            onGroupChange={onModelGroupChange}
            onSelectedChange={toggleModel}
            selectedModelIds={selectedModelIds}
          />
        ) : (
          <ModelList
            models={state.models}
            onSelectedChange={toggleModel}
            selectedModelIds={selectedModelIds}
          />
        )}
      </div>
    </ProviderStatusCard>
  );
};
