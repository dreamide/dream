import { Shield, ShieldAlert, ShieldPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
} from "@/components/ui/select";
import type { ChatPermissionMode } from "@/types/ide";

export const PERMISSION_MODE_OPTIONS = [
  { value: "ask", label: "askPermissions", icon: Shield },
  { value: "auto-accept-edits", label: "acceptEdits", icon: ShieldPlus },
  { value: "full-access", label: "fullAccess", icon: ShieldAlert },
] as const;

export function PermissionSelector({
  disabled,
  fieldId,
  value,
  onChange,
}: {
  disabled?: boolean;
  /** Use a labelled form field in settings and the compact button in chat. */
  fieldId?: string;
  value: ChatPermissionMode;
  onChange: (value: ChatPermissionMode) => void;
}) {
  const t = useTranslations("chat");
  const selected =
    PERMISSION_MODE_OPTIONS.find((option) => option.value === value) ??
    PERMISSION_MODE_OPTIONS[0];
  const Icon = selected.icon;

  return (
    <Select
      disabled={disabled}
      value={value}
      onValueChange={(next) => {
        const option = PERMISSION_MODE_OPTIONS.find(
          (option) => option.value === next,
        );
        if (option) onChange(option.value);
      }}
    >
      <SelectTrigger
        id={fieldId}
        aria-label={`${t("permissions")}: ${t(selected.label)}`}
        className={
          fieldId
            ? "w-full md:w-48"
            : "h-7 w-auto shrink-0 gap-1 border-none bg-transparent px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground data-[popup-open]:bg-transparent dark:bg-transparent dark:hover:bg-surface-900 dark:data-[popup-open]:bg-transparent"
        }
        showChevron={!!fieldId}
        title={t("permissions")}
      >
        <Icon className="size-3.5 shrink-0" />
        <span className={fieldId ? "flex-1 text-left" : undefined}>
          {t(selected.label)}
        </span>
      </SelectTrigger>
      <SelectContent
        className={fieldId ? undefined : "text-xs"}
        side={fieldId ? "bottom" : "top"}
      >
        <SelectGroup>
          {!fieldId && <SelectLabel>{t("permissions")}</SelectLabel>}
          {PERMISSION_MODE_OPTIONS.map(({ value, label, icon: OptionIcon }) => (
            <SelectItem
              className={fieldId ? undefined : "text-xs"}
              key={value}
              value={value}
            >
              <span className="flex items-center gap-1.5">
                <OptionIcon className="size-3.5 shrink-0" />
                <span>{t(label)}</span>
              </span>
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}
