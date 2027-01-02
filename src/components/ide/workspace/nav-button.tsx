import { SquarePen } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ComponentProps, PropsWithChildren } from "react";
import { Button } from "@/components/ui/button";
import { ListRow } from "@/components/ui/list-row";
import { cn } from "@/lib/utils";

const workspaceAction =
  "text-muted-foreground hover:bg-transparent hover:text-foreground focus-visible:text-foreground dark:hover:bg-transparent";

export const WorkspaceNavButton = ({
  active,
  accent,
  children,
  className,
  title,
  ...props
}: PropsWithChildren<
  ComponentProps<typeof Button> & {
    active?: boolean;
    accent?: boolean;
    title: string;
  }
>) => (
  <Button
    aria-label={props["aria-label"] ?? title}
    className={cn(
      "size-8 [-webkit-app-region:no-drag]",
      active
        ? "bg-muted text-foreground hover:bg-muted hover:text-foreground"
        : accent
          ? undefined
          : workspaceAction,
      className,
    )}
    size="icon"
    title={title}
    variant={!active && accent ? "accent-subtle" : "ghost"}
    {...props}
  >
    {children}
  </Button>
);

/** The row that starts a chat, atop a sidebar that collapses to a rail. */
export function WorkspaceNewChatButton({
  className,
  collapsed = false,
  onClick,
}: {
  className?: string;
  collapsed?: boolean;
  onClick: () => void;
}) {
  const t = useTranslations("workspace");
  const label = t("newChat");
  return (
    <ListRow
      aria-label={label}
      className={cn(
        "min-w-0 overflow-hidden",
        // Collapsed, it is one of the rail's icon buttons.
        collapsed && workspaceAction,
        className,
      )}
      onClick={onClick}
      title={collapsed ? label : undefined}
    >
      <SquarePen className={cn(!collapsed && "text-muted-foreground")} />
      <span
        className={cn(
          "truncate motion-safe:transition-opacity",
          collapsed && "opacity-0",
        )}
      >
        {label}
      </span>
    </ListRow>
  );
}
