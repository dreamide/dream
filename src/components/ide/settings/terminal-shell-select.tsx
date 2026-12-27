import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { terminalClient } from "@/lib/terminal-client";
import type { TerminalShellOption } from "@/types/ide";
import { useIdeStore } from "../ide-store";

// Discovery describes the local host. A configured command may point to
// another host or include arguments that distinguish it from a listed shell.
export function TerminalShellSelect() {
  const settingsT = useTranslations("settings");
  const terminalT = useTranslations("terminal");
  const shellPath = useIdeStore((s) => s.settings.shellPath);
  const setSettings = useIdeStore((s) => s.setSettings);
  const [shells, setShells] = useState<TerminalShellOption[]>([]);
  const ready = useIdeStore((s) => s.homeCatalog.loaded);
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    async function discover() {
      try {
        const options = await terminalClient.detectShells();
        if (!cancelled) setShells(options);
      } catch {
        // Keep displaying the configured command when the host is unavailable.
      }
    }
    void discover();
    return () => {
      cancelled = true;
    };
  }, [ready]);
  const configured =
    shellPath && !shells.some((shell) => shell.shellPath === shellPath)
      ? { id: "configured", label: shellPath, shellPath }
      : null;
  const options = configured ? [configured, ...shells] : shells;
  const selected = options.find((shell) => shell.shellPath === shellPath);

  return (
    <Select
      disabled={shells.length === 0}
      onValueChange={(value) => {
        if (!value) {
          return;
        }

        setSettings((previous) => ({
          ...previous,
          shellPath: value,
        }));
      }}
      value={selected?.shellPath ?? null}
    >
      <SelectTrigger aria-label={settingsT("shellPath")} className="w-full">
        <SelectValue>{selected?.label ?? terminalT("systemShell")}</SelectValue>
      </SelectTrigger>
      <SelectContent align="end" alignItemWithTrigger={false}>
        {options.map((shell) => (
          <SelectItem key={shell.shellPath} value={shell.shellPath}>
            {shell.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
