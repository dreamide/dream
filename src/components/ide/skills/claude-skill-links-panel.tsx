import { useTranslations } from "next-intl";
import { useCallback, useEffect, useState } from "react";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { SettingsGroup } from "../settings/settings-shared";
import {
  type ClaudeSkillLinkStatus,
  fetchClaudeSkillLinksRequest,
  setClaudeSkillLinksRequest,
} from "./skills-api";

/**
 * The opt-in switch that links personal `~/.agents/skills` skills into
 * `~/.claude/skills` on `hostId`, so Claude Code loads them natively.
 */
export const ClaudeSkillLinksPanel = ({
  hostId,
  onChanged,
}: {
  hostId: string;
  onChanged: () => void;
}) => {
  const t = useTranslations("skills");
  const [status, setStatus] = useState<ClaudeSkillLinkStatus | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setStatus(await fetchClaudeSkillLinksRequest(hostId));
    } catch (loadError) {
      setError(
        loadError instanceof Error ? loadError.message : t("linksFailed"),
      );
    }
  }, [hostId, t]);

  useEffect(() => {
    setStatus(null);
    void load();
  }, [load]);

  const handleChange = async (enabled: boolean) => {
    setIsSaving(true);
    setError(null);
    try {
      setStatus(await setClaudeSkillLinksRequest(enabled, hostId));
      onChanged();
    } catch (saveError) {
      setError(
        saveError instanceof Error ? saveError.message : t("linksFailed"),
      );
    } finally {
      setIsSaving(false);
    }
  };

  const summary = status
    ? status.enabled
      ? t("linksSummaryOn", { count: status.linked.length })
      : t("linksSummaryOff", { count: status.pending.length })
    : null;
  const messages = [...(status?.errors ?? []), ...(error ? [error] : [])];

  return (
    <SettingsGroup>
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1 space-y-1">
          <div className="font-medium text-sm">{t("linksLabel")}</div>
          <p className="text-muted-foreground text-xs">
            {t("linksHelp")}
            {summary ? ` ${summary}` : null}
            {status && status.conflicts.length > 0 ? (
              <>
                {" "}
                <span
                  className="cursor-help underline decoration-dotted underline-offset-2"
                  title={t("linksConflictsTitle", {
                    names: status.conflicts.map((item) => item.name).join(", "),
                  })}
                >
                  {t("linksConflicts", { count: status.conflicts.length })}
                </span>
              </>
            ) : null}
          </p>
          {messages.map((message) => (
            <p className="text-destructive text-xs" key={message} role="alert">
              {message}
            </p>
          ))}
        </div>
        <div className="flex size-6 items-center justify-center">
          {isSaving || (!status && !error) ? (
            <Spinner className="size-3.5" />
          ) : null}
        </div>
        <Switch
          aria-label={t("linksLabel")}
          checked={status?.enabled ?? false}
          disabled={isSaving || !status}
          onCheckedChange={(checked) => void handleChange(checked)}
        />
      </div>
    </SettingsGroup>
  );
};
