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
import { BotDialog } from "./bots/bot-dialog";
import { CollectionDialog } from "./imagine/collection-dialog";
import { ImagineIcon } from "./imagine/imagine-icon";

export function EmptyNamedWorkspace({ view }: { view: "bots" | "imagine" }) {
  const bots = useTranslations("bots");
  const imagine = useTranslations("imagine");
  const workspace = useTranslations("workspace");
  const [creating, setCreating] = useState(false);
  const isImagine = view === "imagine";
  const Icon = isImagine ? ImagineIcon : Bot;
  const CreateDialog = isImagine ? CollectionDialog : BotDialog;

  return (
    <Empty className="h-full gap-6 rounded-none border-0 p-6">
      <EmptyHeader className="max-w-md gap-4">
        <EmptyMedia className="mb-0 size-16 rounded-full" variant="icon">
          <Icon className="size-8" />
        </EmptyMedia>
        <EmptyTitle>
          {isImagine ? imagine("title") : workspace("bots")}
        </EmptyTitle>
        <EmptyDescription>
          {isImagine ? imagine("description") : bots("description")}
        </EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => setCreating(true)} size="lg">
          <Plus className="size-4" />
          {isImagine ? imagine("newCollection") : bots("create")}
        </Button>
      </EmptyContent>
      {creating && (
        <CreateDialog onClose={() => setCreating(false)} remove={false} />
      )}
    </Empty>
  );
}
