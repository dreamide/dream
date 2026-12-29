import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { getDesktopApi } from "@/lib/electron";
import { getDefaultModelSelection } from "@/lib/ide-defaults";
import type { ProjectConfig } from "@/types/ide";
import { PermissionSelector } from "../chat/permission-selector";
import { HostAwayNotice, useHostAway } from "../connection/host-away-notice";
import { useIdeStore } from "../ide-store";
import { ModelSelectionControl } from "../settings/model-selection-control";
import { hostModelGroups } from "../store/host-preferences";

export type ProjectChatChanges = Partial<
  Pick<
    ProjectConfig,
    | "useProjectModel"
    | "provider"
    | "model"
    | "modelSpeed"
    | "reasoningEffort"
    | "defaultPermissionMode"
  >
>;

export function ProjectChatDefaults({
  project,
  onChange,
}: {
  project: ProjectConfig;
  onChange: (changes: ProjectChatChanges) => void;
}) {
  const t = useTranslations("settings");
  const chatT = useTranslations("chat");
  const away = useHostAway(project);
  const ready = !away;
  const settings = useIdeStore((state) => state.settings);
  const listings = useIdeStore((state) => state.providerModels);
  const refresh = useIdeStore((state) => state.refreshProviderModels);
  useEffect(() => {
    if (ready) void refresh({});
  }, [ready, refresh]);

  if (away) return <HostAwayNotice away={away} />;

  const defaults = getDefaultModelSelection(settings);
  const selection = project.useProjectModel ? project : defaults;
  return (
    <section
      aria-labelledby="project-chat-defaults"
      className="min-w-0 space-y-4 border-t pt-4"
    >
      <div className="flex items-center justify-between gap-3">
        <h3
          id="project-chat-defaults"
          className="text-muted-foreground text-sm"
        >
          {t("newChatDefaults")}
        </h3>
        <Button
          type="button"
          variant="outline"
          size="sm"
          title={t("useHostDefaults")}
          disabled={!project.useProjectModel && !project.defaultPermissionMode}
          onClick={() =>
            onChange({
              ...defaults,
              useProjectModel: undefined,
              defaultPermissionMode: undefined,
            })
          }
        >
          <RotateCcw className="size-4" />
          {t("reset")}
        </Button>
      </div>
      <div className="space-y-2">
        <Label htmlFor="project-model">{chatT("model")}</Label>
        <ModelSelectionControl
          id="project-model"
          groups={hostModelGroups(
            settings,
            listings,
            !!getDesktopApi()?.externalOrigin,
          )}
          value={{
            model: selection.model,
            modelSpeed: selection.modelSpeed,
            provider: selection.provider,
            reasoningEffort: selection.reasoningEffort,
          }}
          onChange={(next) =>
            onChange({
              ...next,
              useProjectModel: true,
              provider: next.provider ?? selection.provider,
            })
          }
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="project-permissions">{chatT("permissions")}</Label>
        <PermissionSelector
          fieldId="project-permissions"
          value={
            project.defaultPermissionMode ?? settings.defaultPermissionMode
          }
          onChange={(defaultPermissionMode) =>
            onChange({ defaultPermissionMode })
          }
        />
      </div>
    </section>
  );
}
