import { Check, Copy } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ComponentProps, useEffect, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { fetchApiBlob, getProjectFileRawUrl } from "@/lib/api-client";
import { copyImageToClipboard } from "@/lib/copy-image";

const COPIED_FEEDBACK_MS = 2000;

/** Copies an image file of a Project, and says for a moment that it did. */
export const CopyProjectImageButton = ({
  file,
  projectPath,
  ...props
}: Omit<ComponentProps<typeof Button>, "children" | "onClick"> & {
  file: string;
  projectPath: string;
}) => {
  const t = useTranslations("imageViewer");
  const [last, setLast] = useState<{ file: string } | null>(null);

  useEffect(() => {
    if (!last) return;
    const timer = window.setTimeout(() => setLast(null), COPIED_FEEDBACK_MS);
    return () => window.clearTimeout(timer);
  }, [last]);

  const copy = async () => {
    let url: string | null = null;
    try {
      const blob = await fetchApiBlob(getProjectFileRawUrl(projectPath, file));
      url = URL.createObjectURL(blob);
      await copyImageToClipboard(url);
      setLast({ file });
    } catch (error) {
      setLast(null);
      toast.error(t("copyFailed"), {
        description: error instanceof Error ? error.message : String(error),
      });
    } finally {
      if (url) URL.revokeObjectURL(url);
    }
  };

  const done = last?.file === file;
  const label = t(done ? "copied" : "copyImage");
  return (
    <Button
      aria-label={label}
      onClick={() => void copy()}
      title={label}
      {...props}
    >
      {done ? <Check /> : <Copy />}
    </Button>
  );
};
