import { getProjectRelativeFilePath } from "@dream/protocol/change-path.js";
import { isImageFile } from "@dream/protocol/image-files.js";
import { ExternalLink, ImageIcon, ImageOff } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import {
  describeImage,
  getToolCallSource,
  type ToolLikePart,
} from "../assistant-message-tools";
import { useOpenLocalPath } from "../connection/use-open-local-path";
import { useChatImage } from "../imagine/chat-image";
import { ProjectImage } from "../project-image";
import {
  ActionApproval,
  ApprovalStatusLabel,
  CHIP_ERROR_SUBTEXT_CLASSES,
  CHIP_SUBTEXT_CLASSES,
  ChipButton,
  getToolChipState,
  type ToolApprovalHandler,
} from "./shared";

/** Where in the Project the image is, or null when it is outside. */
const fileInProject = (
  { file, path }: { file: string | null; path: string | null },
  projectPath: string,
) => {
  if (file) return file;
  if (!path) return null;
  const relative = getProjectRelativeFilePath(path, projectPath);
  return relative && relative !== path.replace(/\\/g, "/") ? relative : null;
};

/**
 * An image the agent created, shown in the message. An agent leaves one it
 * made outside a collection in its own session folder, which the Host does
 * not serve, so that one opens in the system's viewer instead.
 */
export const ImageCall = ({
  onToolApproval,
  part,
  projectPath,
  streaming,
}: {
  onToolApproval?: ToolApprovalHandler;
  part: ToolLikePart;
  projectPath: string;
  streaming: boolean;
}) => {
  const t = useTranslations("imagine");
  const assistantT = useTranslations("assistant");
  const commonT = useTranslations("common");
  const openLocalPath = useOpenLocalPath();
  const { hasError, isApprovalRequested, isRunning, state } =
    getToolChipState(part);
  const image = describeImage(getToolCallSource(part));
  const file = fileInProject(image, projectPath);
  const { deleted, showImage } = useChatImage(
    isRunning || isApprovalRequested || hasError ? null : file,
    streaming,
  );
  const elsewhere =
    !file && image.path && isImageFile(image.path) ? image.path : null;
  const label = image.prompt ?? t("image");
  const picture = file ? (
    <ProjectImage
      alt={label}
      className="h-72 min-w-48 max-w-full rounded-lg"
      filePath={file}
      projectPath={projectPath}
    />
  ) : null;

  return (
    <div className="my-1.5 flex w-full flex-col items-start gap-2">
      <div className="flex max-w-full items-center gap-2">
        <ChipButton
          aria-label={label}
          canExpand={false}
          expanded={false}
          hasError={hasError}
          onExpandedChange={() => {}}
          pending={isRunning || isApprovalRequested}
          tone="violet"
        >
          <ImageIcon className="size-3.5 shrink-0" />
          <span className="max-w-80 truncate font-medium" title={label}>
            {label}
          </span>
          {isRunning ? (
            <span className={CHIP_SUBTEXT_CLASSES}>{t("creating")}</span>
          ) : null}
          {hasError ? (
            <span className={CHIP_ERROR_SUBTEXT_CLASSES}>
              {assistantT("error")}
            </span>
          ) : null}
        </ChipButton>
        <ApprovalStatusLabel approval={part.approval} state={state} />
        {elsewhere ? (
          <Button
            onClick={() => openLocalPath(elsewhere, null)}
            size="xs"
            variant="ghost"
          >
            <ExternalLink />
            {commonT("open")}
          </Button>
        ) : null}
      </div>
      <ActionApproval
        approval={part.approval}
        onToolApproval={onToolApproval}
        state={state}
      >
        <span>{assistantT("allowTool", { tool: t("image") })}</span>
      </ActionApproval>
      {hasError ? (
        <p className="text-destructive text-sm">{part.errorText}</p>
      ) : null}
      {file ? (
        deleted ? (
          <span
            className="inline-flex items-center gap-2 rounded-lg border border-dashed px-3 py-2 text-muted-foreground text-sm"
            title={file}
          >
            <ImageOff aria-hidden className="size-4" />
            {t("imageDeleted")}
          </span>
        ) : showImage ? (
          <button
            aria-label={file}
            className="max-w-full rounded-lg outline-none focus-visible:ring-[3px] focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500"
            onClick={() => showImage(file)}
            title={file}
            type="button"
          >
            {picture}
          </button>
        ) : (
          picture
        )
      ) : null}
    </div>
  );
};
