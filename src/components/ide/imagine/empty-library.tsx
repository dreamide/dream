import { Plus } from "lucide-react";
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
import { CollectionDialog } from "./collection-dialog";
import { ImagineIcon } from "./imagine-icon";

/** The library before it has a collection. */
export function EmptyLibrary() {
  const t = useTranslations("imagine");
  const [creating, setCreating] = useState(false);

  return (
    <Empty className="h-full gap-6 rounded-none border-0 p-6">
      <EmptyHeader className="max-w-md gap-4">
        <EmptyMedia className="mb-0 size-16 rounded-full" variant="icon">
          <ImagineIcon className="size-8" />
        </EmptyMedia>
        <EmptyTitle>{t("title")}</EmptyTitle>
        <EmptyDescription>{t("description")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button onClick={() => setCreating(true)} size="lg">
          <Plus className="size-4" />
          {t("newCollection")}
        </Button>
      </EmptyContent>
      {creating && (
        <CollectionDialog onClose={() => setCreating(false)} remove={false} />
      )}
    </Empty>
  );
}
