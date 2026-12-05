// The fields of a Bot that the dialog creating one and its profile's
// Settings tab both edit: its name, model, permission limit and
// instructions.
import { useTranslations } from "next-intl";
import { useMemo } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { getModelOptionsForProvider } from "@/lib/ide-defaults";
import type { BotPermissionLimit, ReasoningEffort } from "@/types/ide";
import { PERMISSION_MODE_OPTIONS } from "../chat/permission-selector";
import { useIdeStore } from "../ide-store";
import { ALL_PROVIDERS } from "../ide-types";
import {
  ModelSelectionControl,
  type ModelSelectionGroup,
} from "../settings/model-selection-control";

const INSTRUCTIONS_MAX_CHARS = 20_000;
const NAME_MAX_CHARS = 80;

export interface BotFormState {
  name: string;
  hostId: string;
  model: string;
  reasoningEffort: ReasoningEffort | null;
  permissionLimit: BotPermissionLimit;
  instructions: string;
}

/** The enabled models, by Provider, as Settings offers them. */
export const useModelGroups = (): ModelSelectionGroup[] => {
  const settings = useIdeStore((state) => state.settings);
  const providerModels = useIdeStore((state) => state.providerModels);
  return useMemo(
    () =>
      ALL_PROVIDERS.map((provider) => ({
        models: getModelOptionsForProvider(
          provider,
          settings,
          providerModels[provider].models,
        ),
        provider,
      })).filter((group) => group.models.length > 0),
    [providerModels, settings],
  );
};

export const providerOf = (groups: ModelSelectionGroup[], model: string) =>
  groups.find((group) => group.models.some((item) => item.id === model))
    ?.provider ?? null;

export const BotNameField = ({
  autoFocus = false,
  idPrefix,
  onChange,
  value,
}: {
  autoFocus?: boolean;
  /** Keeps the field's id apart from another form's on screen. */
  idPrefix: string;
  onChange: (value: string) => void;
  value: string;
}) => {
  const t = useTranslations("bots");
  return (
    <div className="space-y-2">
      <Label htmlFor={`${idPrefix}-name`}>{t("name")}</Label>
      <Input
        autoFocus={autoFocus}
        id={`${idPrefix}-name`}
        maxLength={NAME_MAX_CHARS}
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("namePlaceholder")}
        required
        value={value}
      />
    </div>
  );
};

/** The model, permission limit and instructions, in both forms. */
export const BotSharedFields = ({
  form,
  groups,
  idPrefix,
  setForm,
}: {
  form: BotFormState;
  groups: ModelSelectionGroup[];
  /** Keeps the fields' ids apart from another form's on screen. */
  idPrefix: string;
  setForm: (update: (current: BotFormState) => BotFormState) => void;
}) => {
  const t = useTranslations("bots");
  const chatT = useTranslations("chat");
  const permission =
    PERMISSION_MODE_OPTIONS.find(
      (option) => option.value === form.permissionLimit,
    ) ?? PERMISSION_MODE_OPTIONS[1];
  return (
    <>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-model`}>{t("model")}</Label>
        <ModelSelectionControl
          groups={groups}
          id={`${idPrefix}-model`}
          showSpeed={false}
          onChange={(next) =>
            setForm((current) => ({
              ...current,
              model: next.model,
              reasoningEffort: next.reasoningEffort,
            }))
          }
          value={{
            model: form.model,
            modelSpeed: "standard",
            reasoningEffort: form.reasoningEffort,
          }}
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-permission-limit`}>
          {t("permissionLimit")}
        </Label>
        <Select
          onValueChange={(value) => {
            const option = PERMISSION_MODE_OPTIONS.find(
              (item) => item.value === value,
            );
            if (option) {
              setForm((current) => ({
                ...current,
                permissionLimit: option.value,
              }));
            }
          }}
          value={form.permissionLimit}
        >
          <SelectTrigger
            className="w-full sm:w-56"
            id={`${idPrefix}-permission-limit`}
          >
            <SelectValue>
              <span className="flex items-center gap-2">
                <permission.icon className="size-4 shrink-0" />
                {chatT(permission.label)}
              </span>
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {PERMISSION_MODE_OPTIONS.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                <span className="flex items-center gap-2">
                  <option.icon className="size-4 shrink-0" />
                  {chatT(option.label)}
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-muted-foreground text-xs">
          {t("permissionLimitDescription")}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-instructions`}>{t("instructions")}</Label>
        <Textarea
          className="min-h-40 font-mono text-xs"
          id={`${idPrefix}-instructions`}
          maxLength={INSTRUCTIONS_MAX_CHARS}
          onChange={(event) =>
            setForm((current) => ({
              ...current,
              instructions: event.target.value,
            }))
          }
          placeholder={t("instructionsPlaceholder")}
          value={form.instructions}
        />
        <p className="text-muted-foreground text-xs">
          {t("instructionsDescription")}
        </p>
      </div>
    </>
  );
};
