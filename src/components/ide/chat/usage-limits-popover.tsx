import { GaugeIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import type { ChatConfig } from "@/types/ide";
import { PROVIDER_PRESENTATION, ProviderIcon } from "../provider-presentation";
import { UsageLimits } from "../usage-limits";

export const UsageLimitsPopover = ({
  provider,
}: {
  provider: ChatConfig["provider"];
}) => {
  const usageT = useTranslations("usage");
  const [open, setOpen] = useState(false);
  const usageTitle =
    provider === "opencode" ? usageT("usageStats") : usageT("planUsage");

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            aria-label={usageTitle}
            className="h-7 border-none bg-transparent px-2 text-muted-foreground shadow-none hover:bg-accent hover:text-foreground"
            title={usageTitle}
            type="button"
            variant="ghost"
          />
        }
      >
        <GaugeIcon className="size-3.5" />
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-72 gap-4 rounded-lg bg-popover p-3"
        side="top"
      >
        <div className="flex items-center gap-2 font-medium text-sm">
          <ProviderIcon
            aria-hidden="true"
            branded
            className="size-4 shrink-0 text-foreground"
            provider={provider}
            role="presentation"
          />
          <span>{PROVIDER_PRESENTATION[provider].label}</span>
        </div>
        {open && <UsageLimits provider={provider} surface="popover" />}
      </PopoverContent>
    </Popover>
  );
};
