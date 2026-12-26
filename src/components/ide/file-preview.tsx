import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { fetchApiBlob, getProjectFileRawUrl } from "@/lib/api-client";

export function useImagePreview({
  describeError,
  hostId,
  projectPath,
  selectedFileIsImage,
  selectedFilePath,
}: {
  describeError: (error: unknown, fallback: string) => string;
  hostId: string;
  projectPath: string | null;
  selectedFileIsImage: boolean;
  selectedFilePath: string | null;
}) {
  const panelsT = useTranslations("panels");
  const [selectedImagePreviewUrl, setSelectedImagePreviewUrl] = useState<
    string | null
  >(null);
  const [imageLoading, setImageLoading] = useState(false);
  const [imageError, setImageError] = useState<string | null>(null);
  const selectedImagePreviewUrlRef = useRef<string | null>(null);

  const replaceSelectedImagePreviewUrl = useCallback((url: string | null) => {
    setSelectedImagePreviewUrl(url);

    const previousUrl = selectedImagePreviewUrlRef.current;
    if (previousUrl && previousUrl !== url) {
      URL.revokeObjectURL(previousUrl);
    }
    selectedImagePreviewUrlRef.current = url;
  }, []);

  useEffect(
    () => () => {
      if (selectedImagePreviewUrlRef.current) {
        URL.revokeObjectURL(selectedImagePreviewUrlRef.current);
        selectedImagePreviewUrlRef.current = null;
      }
    },
    [],
  );

  useEffect(() => {
    if (!projectPath || !selectedFilePath || !selectedFileIsImage) {
      replaceSelectedImagePreviewUrl(null);
      setImageError(null);
      return;
    }

    let cancelled = false;

    const loadSelectedImage = async () => {
      setImageLoading(true);
      setImageError(null);
      replaceSelectedImagePreviewUrl(null);

      try {
        const blob = await fetchApiBlob(
          getProjectFileRawUrl(projectPath, selectedFilePath, hostId),
        );
        const objectUrl = URL.createObjectURL(blob);

        if (cancelled) {
          URL.revokeObjectURL(objectUrl);
          return;
        }

        replaceSelectedImagePreviewUrl(objectUrl);
      } catch (error) {
        if (!cancelled) {
          setImageError(describeError(error, panelsT("failedToReadImage")));
        }
      } finally {
        if (!cancelled) {
          setImageLoading(false);
        }
      }
    };

    void loadSelectedImage();

    return () => {
      cancelled = true;
    };
  }, [
    describeError,
    hostId,
    panelsT,
    projectPath,
    replaceSelectedImagePreviewUrl,
    selectedFileIsImage,
    selectedFilePath,
  ]);

  return { imageError, imageLoading, selectedImagePreviewUrl };
}
export function CloseFileDialog({
  pendingCloseTab,
  setPendingCloseTab,
  handleDiscardAndClosePendingTab,
  handleSaveAndClosePendingTab,
}: {
  pendingCloseTab: string | null;
  setPendingCloseTab: (path: null) => void;
  handleDiscardAndClosePendingTab: () => void;
  handleSaveAndClosePendingTab: () => void;
}) {
  const panelsT = useTranslations("panels");
  const commonT = useTranslations("common");
  return (
    <AlertDialog
      open={pendingCloseTab !== null}
      onOpenChange={(open) => {
        if (!open) {
          setPendingCloseTab(null);
        }
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {panelsT("saveChangesTitle", {
              name: pendingCloseTab?.split("/").pop() ?? "",
            })}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {panelsT("saveChangesDescription")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{commonT("cancel")}</AlertDialogCancel>
          <AlertDialogAction
            variant="outline"
            onClick={handleDiscardAndClosePendingTab}
          >
            {panelsT("dontSave")}
          </AlertDialogAction>
          <AlertDialogAction
            onClick={() => void handleSaveAndClosePendingTab()}
          >
            {commonT("save")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
