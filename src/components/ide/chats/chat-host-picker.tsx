import { useTranslations } from "next-intl";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";
import { getClientPlatform } from "@/lib/connections/platform";
import { LOCAL_HOST_ID } from "@/lib/host-routing";
import type { ProjectConfig } from "@/types/ide";
import { ProjectHostLabel } from "../ssh/project-host-label";
import { useHostChoices } from "../ssh/use-host-choices";

export const ChatHostPicker = ({
  project,
  connecting,
  onChange,
}: {
  project: ProjectConfig;
  connecting: boolean;
  onChange: (host: string) => void;
}) => {
  const hosts = useHostChoices();
  const t = useTranslations("projects");
  const sshT = useTranslations("sshHosts");
  const platform = getClientPlatform();
  const hostId = project.hostId ?? LOCAL_HOST_ID;
  if (!hosts.length && hostId === LOCAL_HOST_ID) {
    return <ProjectHostLabel project={project} />;
  }
  return (
    <Select
      value={hostId}
      onValueChange={(value) => {
        if (value && value !== hostId) onChange(value);
      }}
    >
      <SelectTrigger
        size="sm"
        disabled={connecting}
        aria-busy={connecting}
        className="min-w-0 max-w-48 gap-1 px-2 text-xs"
      >
        <span className="sr-only">{t("newChatOn")}</span>
        <ProjectHostLabel project={project} className="px-0 text-foreground" />
        {connecting && <Spinner className="size-3.5" />}
      </SelectTrigger>
      <SelectContent align="start" side="top" alignItemWithTrigger={false}>
        <SelectGroup>
          <SelectLabel>{t("newChatOn")}</SelectLabel>
          <SelectItem value={LOCAL_HOST_ID}>
            {platform.kind === "web"
              ? platform.homeLabel
              : sshT("localMachine")}
          </SelectItem>
          {hosts.map((host) => (
            <SelectItem key={host.id} value={host.id}>
              {host.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
};
