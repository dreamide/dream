import { Shield, ShieldAlert, ShieldPlus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";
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

const rank = (mode: ChatPermissionMode) =>
  PERMISSION_MODE_OPTIONS.findIndex((option) => option.value === mode);

/**
 * The permission mode a turn runs with: `value`, or `limit` when `value`
 * asks for more (a Bot's chats never act beyond its limit).
 */
export const cappedPermissionMode = (
  value: ChatPermissionMode,
  limit?: ChatPermissionMode,
): ChatPermissionMode => (limit && rank(value) > rank(limit) ? limit : value);

export function PermissionSelector({
  value,
  onChange,
  limit,
}: {
  value: ChatPermissionMode;
  onChange: (value: ChatPermissionMode) => void;
  /** The most the chat may be given; modes beyond it are shown disabled. */
  limit?: ChatPermissionMode;
}) {
  const t = useTranslations("chat");
  const shown = cappedPermissionMode(value, limit);
  const selected =
    PERMISSION_MODE_OPTIONS.find((option) => option.value === shown) ??
    PERMISSION_MODE_OPTIONS[0];
  const Icon = selected.icon;
  const noteId = useId();
  const beyond = (mode: ChatPermissionMode) =>
    limit !== undefined && rank(mode) > rank(limit);
  const capped = PERMISSION_MODE_OPTIONS.some((option) => beyond(option.value));

  return (
    <Select
      value={shown}
      onValueChange={(next) => {
        const option = PERMISSION_MODE_OPTIONS.find(
          (option) => option.value === next,
        );
        if (option) onChange(option.value);
      }}
    >
      <SelectTrigger
        aria-label={`${t("permissions")}: ${t(selected.label)}`}
        className="h-7 w-auto shrink-0 gap-1 border-none bg-transparent px-2 text-xs font-medium text-muted-foreground shadow-none hover:bg-accent hover:text-foreground data-[popup-open]:bg-transparent dark:bg-transparent dark:hover:bg-surface-900 dark:data-[popup-open]:bg-transparent"
        showChevron={false}
        title={t("permissions")}
      >
        <Icon className="size-3.5 shrink-0" />
        <span>{t(selected.label)}</span>
      </SelectTrigger>
      <SelectContent className="text-xs" side="top">
        <SelectGroup>
          <SelectLabel>{t("permissions")}</SelectLabel>
          {PERMISSION_MODE_OPTIONS.map(({ value, label, icon: OptionIcon }) => (
            <SelectItem
              className="text-xs"
              aria-describedby={beyond(value) ? noteId : undefined}
              disabled={beyond(value)}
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
        {capped ? (
          <p
            className="max-w-56 px-2 py-1.5 text-muted-foreground text-xs"
            id={noteId}
          >
            {t("permissionBotLimitNote")}
          </p>
        ) : null}
      </SelectContent>
    </Select>
  );
}
