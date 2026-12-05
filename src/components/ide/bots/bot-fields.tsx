// The fields of a Bot that the dialog creating one and its Settings modal
// both edit: its name, avatar, model, permission limit and instructions.
import { Pencil, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";
import { getModelOptionsForProvider } from "@/lib/ide-defaults";
import type {
  BotPermissionLimit,
  BotRecord,
  ModelSpeed,
  ReasoningEffort,
} from "@/types/ide";
import { PERMISSION_MODE_OPTIONS } from "../chat/permission-selector";
import { useIdeStore } from "../ide-store";
import { ALL_PROVIDERS } from "../ide-types";
import {
  ModelSelectionControl,
  type ModelSelectionGroup,
} from "../settings/model-selection-control";
import { BotAvatar } from "./bot-avatar";

const INSTRUCTIONS_MAX_CHARS = 20_000;
const NAME_MAX_CHARS = 80;
const AVATAR_MAX_BYTES = 5 * 1024 * 1024;
const AVATAR_MAX_SIZE_PX = 128;
const AVATAR_DATA_URL_MAX_CHARS = 200_000;
const AVATAR_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/svg+xml,image/x-icon,image/vnd.microsoft.icon,image/avif,image/bmp,.ico";

export interface BotFormState {
  avatar: BotRecord["avatar"];
  name: string;
  hostId: string;
  model: string;
  modelSpeed: ModelSpeed;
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

const encodeAvatarImage = async (file: File): Promise<string> => {
  if (file.size > AVATAR_MAX_BYTES) throw new Error("Image too large");
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const side = Math.min(image.naturalWidth, image.naturalHeight);
    if (side <= 0) throw new Error("Empty image");
    const sx = Math.floor((image.naturalWidth - side) / 2);
    const sy = Math.floor((image.naturalHeight - side) / 2);
    const outSize = Math.max(1, Math.min(AVATAR_MAX_SIZE_PX, side));
    const canvas = document.createElement("canvas");
    canvas.width = outSize;
    canvas.height = outSize;
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Unable to process image");
    context.drawImage(image, sx, sy, side, side, 0, 0, outSize, outSize);
    const dataUrl = canvas.toDataURL("image/png");
    if (dataUrl.length > AVATAR_DATA_URL_MAX_CHARS) {
      throw new Error("Encoded image too large");
    }
    return dataUrl;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};

export const BotAvatarField = ({
  botId,
  disabled = false,
  idPrefix,
  name,
  onChange,
  onUploadingChange,
  value,
}: {
  botId: string;
  disabled?: boolean;
  idPrefix: string;
  name: string;
  onChange: (avatar: BotRecord["avatar"]) => void;
  onUploadingChange?: (uploading: boolean) => void;
  value: BotRecord["avatar"];
}) => {
  const t = useTranslations("bots");
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const upload = async (file: File) => {
    setUploading(true);
    onUploadingChange?.(true);
    setError(null);
    try {
      const image = await encodeAvatarImage(file);
      onChange({ ...value, image });
    } catch {
      setError(t("avatarLoadFailed"));
    } finally {
      setUploading(false);
      onUploadingChange?.(false);
    }
  };

  const reset = () => {
    setError(null);
    const { image: _image, ...rest } = value;
    onChange(rest);
  };

  const busy = disabled || uploading;
  return (
    <div className="space-y-2">
      <Label htmlFor={`${idPrefix}-avatar`}>{t("avatar")}</Label>
      <input
        accept={AVATAR_ACCEPT}
        disabled={busy}
        hidden
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) void upload(file);
        }}
        ref={inputRef}
        type="file"
      />
      <div className="flex items-center gap-2">
        <button
          aria-busy={uploading}
          aria-label={t("changeAvatar")}
          className="group relative flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-muted-foreground transition-colors hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
          disabled={busy}
          id={`${idPrefix}-avatar`}
          onClick={() => inputRef.current?.click()}
          title={t("changeAvatar")}
          type="button"
        >
          {uploading ? (
            <Spinner className="size-5" />
          ) : (
            <BotAvatar
              bot={{ avatar: value, id: botId, name }}
              className="size-full text-lg"
            />
          )}
          <span
            aria-hidden="true"
            className="absolute inset-0 flex items-center justify-center bg-black/45 text-white opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
          >
            <Pencil className="size-4" />
          </span>
        </button>
        {value.image ? (
          <Button
            aria-label={t("resetAvatar")}
            className="text-muted-foreground"
            disabled={busy}
            onClick={reset}
            size="icon-sm"
            title={t("resetAvatar")}
            type="button"
            variant="ghost"
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </div>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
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
          onChange={(next) =>
            setForm((current) => ({
              ...current,
              model: next.model,
              modelSpeed: next.modelSpeed,
              reasoningEffort: next.reasoningEffort,
            }))
          }
          value={{
            model: form.model,
            modelSpeed: form.modelSpeed,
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
      </div>
      <div className="space-y-2">
        <Label htmlFor={`${idPrefix}-instructions`}>{t("instructions")}</Label>
        <Textarea
          className="min-h-40"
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
      </div>
    </>
  );
};
