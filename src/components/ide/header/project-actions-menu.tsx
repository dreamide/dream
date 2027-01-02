import { Ellipsis, ExternalLink, FilePenLine, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { useIdeStore } from "../ide-store";
import type { StandardTabItem } from "../standard-tabs";
import type { ProjectEditorDestination } from "../use-open-project-folder";
import { OpenInEditorIcon } from "./open-in-editor-icon";

export const ProjectActionsMenu = ({
  children,
  destinations = [],
  onEdit,
  project,
}: {
  children?: ReactNode;
  destinations?: ProjectEditorDestination[];
  onEdit: () => void;
  project: StandardTabItem;
}) => {
  const [open, setOpen] = useState(false);
  const closeProject = useIdeStore((s) => s.closeProject);
  const isMacOs = useIdeStore((s) => s.isMacOs);
  const commonT = useTranslations("common");
  const projectsT = useTranslations("projects");

  return (
    <div
      className={cn(
        "absolute top-1/2 right-0.5 -translate-y-1/2 transition-opacity",
        open
          ? "opacity-100"
          : "opacity-0 group-hover:opacity-100 focus-within:opacity-100",
      )}
    >
      <DropdownMenu onOpenChange={setOpen} open={open}>
        <DropdownMenuTrigger
          render={
            <Button
              aria-label={projectsT("projectActions", { name: project.label })}
              className="h-8 w-8 bg-transparent p-0 hover:!bg-transparent data-[state=open]:!bg-transparent aria-expanded:!bg-transparent [-webkit-app-region:no-drag]"
              onClick={(event) => {
                event.stopPropagation();
              }}
              onPointerDown={(event) => {
                event.stopPropagation();
              }}
              size="icon-sm"
              type="button"
              variant="ghost"
            />
          }
        >
          <Ellipsis className="size-4 opacity-50 transition-opacity group-hover/button:opacity-100" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-44 [-webkit-app-region:no-drag]"
        >
          <DropdownMenuItem onClick={onEdit}>
            <FilePenLine className="size-4" />
            {commonT("edit")}
          </DropdownMenuItem>
          {children}
          {destinations.length > 0 ? (
            <DropdownMenuSub>
              <DropdownMenuSubTrigger>
                <ExternalLink className="size-4" />
                {commonT("openIn")}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent className="[-webkit-app-region:no-drag]">
                {destinations.map(({ editor, open }) => (
                  <DropdownMenuItem key={editor.id} onClick={() => void open()}>
                    <OpenInEditorIcon editor={editor} isMacOs={isMacOs} />
                    {editor.name}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem onClick={() => closeProject(project.id)}>
            <X className="size-4" />
            {commonT("close")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
};
