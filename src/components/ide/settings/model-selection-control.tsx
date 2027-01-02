import { normalizeReasoningEffort } from "@dream/protocol/model-selection.js";
import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  findModelOption,
  type ModelOption,
  narrowModelSpeed,
  narrowReasoningEffort,
  resolveModelOptionCapabilities,
} from "@/lib/models";
import { cn } from "@/lib/utils";
import type { AiProvider, ModelSpeed, ReasoningEffort } from "@/types/ide";
import { MODEL_SPEED_OPTIONS, REASONING_EFFORT_OPTIONS } from "../ide-types";
import { PROVIDER_PRESENTATION } from "../provider-presentation";

export interface ModelSelectionGroup {
  models: ModelOption[];
  unavailable?: ReadonlySet<string>;
  provider: AiProvider;
}

export interface ModelSelectionValue {
  model: string;
  modelSpeed: ModelSpeed;
  /** Optional provider hint for breaking ties across providers. */
  provider?: AiProvider;
  /** `null` is the model's default (medium). */
  reasoningEffort: ReasoningEffort | null;
}

/**
 * Model picker with the effort and speed selects the chosen model supports.
 * `value.model` must already be resolved to an enabled model id.
 */
export const ModelSelectionControl = ({
  disabled = false,
  groups,
  id,
  modelClassName,
  onChange,
  showSpeed = true,
  value,
}: {
  disabled?: boolean;
  groups: ModelSelectionGroup[];
  id: string;
  /** Sizes the model select, which otherwise takes the room left over. */
  modelClassName?: string;
  onChange: (next: ModelSelectionValue) => void;
  /** False for a choice that keeps no speed. */
  showSpeed?: boolean;
  value: ModelSelectionValue;
}) => {
  const modelT = useTranslations("models");
  const settingsT = useTranslations("settings");

  const flatOptions = groups.flatMap((group) =>
    group.models.map((model) => ({ ...model, provider: group.provider })),
  );
  const selectedEntry = findModelOption(
    flatOptions,
    value.model,
    value.provider,
  );
  const capabilities = resolveModelOptionCapabilities(selectedEntry);
  const reasoningEffortOptions = REASONING_EFFORT_OPTIONS.filter((option) =>
    capabilities.reasoningEfforts.includes(option.value),
  );
  const modelSpeedOptions = MODEL_SPEED_OPTIONS.filter((option) =>
    capabilities.speedTiers.includes(option.value),
  );
  const selectedReasoningEffort = narrowReasoningEffort(
    value.reasoningEffort,
    capabilities.reasoningEfforts,
  );
  const selectedModelSpeed = narrowModelSpeed(
    value.modelSpeed,
    capabilities.speedTiers,
  );

  const handleModelChange = (model: string) => {
    const nextEntry = findModelOption(flatOptions, model, value.provider);
    const nextCapabilities = resolveModelOptionCapabilities(nextEntry);
    onChange({
      model,
      modelSpeed: narrowModelSpeed(
        value.modelSpeed,
        nextCapabilities.speedTiers,
      ),
      provider: nextEntry?.provider ?? value.provider,
      reasoningEffort: normalizeReasoningEffort(
        narrowReasoningEffort(
          value.reasoningEffort,
          nextCapabilities.reasoningEfforts,
        ),
      ),
    });
  };

  return (
    <div className="flex w-full flex-col gap-2 sm:flex-row">
      <Select
        disabled={disabled}
        onValueChange={(model) => handleModelChange(model ?? "")}
        value={value.model}
      >
        <SelectTrigger
          className={cn("w-full min-w-0 sm:flex-1", modelClassName)}
          disabled={disabled || groups.length === 0}
          id={id}
        >
          <SelectValue placeholder={settingsT("enableModelFirst")}>
            {selectedEntry?.label}
          </SelectValue>
        </SelectTrigger>
        <SelectContent className="min-w-72">
          {groups.map((group) => (
            <SelectGroup key={group.provider}>
              {groups.length > 1 ? (
                <SelectLabel>
                  {PROVIDER_PRESENTATION[group.provider].label}
                </SelectLabel>
              ) : null}
              {group.models.map((model) => (
                <SelectItem
                  key={`${group.provider}:${model.id}`}
                  value={model.id}
                  disabled={group.unavailable?.has(model.id)}
                >
                  {model.label}
                </SelectItem>
              ))}
            </SelectGroup>
          ))}
        </SelectContent>
      </Select>

      {reasoningEffortOptions.length > 0 && selectedReasoningEffort ? (
        <Select
          disabled={disabled}
          onValueChange={(effort) =>
            onChange({
              ...value,
              reasoningEffort: normalizeReasoningEffort(effort),
            })
          }
          value={selectedReasoningEffort}
        >
          <SelectTrigger
            aria-label={settingsT("effort")}
            className="w-full sm:w-32 sm:shrink-0"
          >
            <SelectValue>{modelT(selectedReasoningEffort)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>{settingsT("effort")}</SelectLabel>
              {reasoningEffortOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {modelT(option.value)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      ) : null}

      {showSpeed && modelSpeedOptions.length > 0 ? (
        <Select
          disabled={disabled}
          onValueChange={(speed) =>
            onChange({ ...value, modelSpeed: speed as ModelSpeed })
          }
          value={selectedModelSpeed}
        >
          <SelectTrigger
            aria-label={settingsT("speed")}
            className="w-full sm:w-32 sm:shrink-0"
          >
            <SelectValue>{modelT(selectedModelSpeed)}</SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              <SelectLabel>{settingsT("speed")}</SelectLabel>
              {modelSpeedOptions.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {modelT(option.value)}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      ) : null}
    </div>
  );
};
