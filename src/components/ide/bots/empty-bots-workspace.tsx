import { Bot, Plus } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { BotDialog } from "./bot-dialog";

export function EmptyBotsWorkspace() {
  const t = useTranslations("bots");
  const workspace = useTranslations("workspace");
  const [creating, setCreating] = useState(false);

  return (
    <Empty className="h-full gap-6 rounded-none border-0 p-6">
      <EmptyHeader className="max-w-md gap-4">
        <EmptyMedia className="mb-0 size-16 rounded-full" variant="icon">
          <Bot className="size-8" />
        </EmptyMedia>
        <EmptyTitle>{workspace("bots")}</EmptyTitle>
        <EmptyDescription>{t("description")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => setCreating(true)} size="lg">
          <Plus className="size-4" />
          {t("create")}
        </Button>
      </EmptyContent>
      {creating && <BotDialog onClose={() => setCreating(false)} />}
    </Empty>
  );
}
