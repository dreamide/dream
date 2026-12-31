import { isImageFile } from "@dream/protocol/image-files.js";
import type { UIMessage } from "ai";
import { ImageOff, Package, PaperclipIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ComponentProps, useContext } from "react";
import {
  Attachment,
  AttachmentInfo,
  AttachmentPreview,
  AttachmentRemove,
  Attachments,
  getMediaCategory,
} from "@/components/ai-elements/attachments";
import { MessageResponse } from "@/components/ai-elements/message";
import { usePromptInputAttachments } from "@/components/ai-elements/prompt-input";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogTrigger } from "@/components/ui/dialog";
import { cn } from "@/lib/utils";
import type { ProjectReference } from "@/types/ide";
import { useChatImage } from "../imagine/chat-image";
import { MaterialFileIcon, MaterialFolderIcon } from "../material-file-icon";
import { ChatFileProject } from "../use-open-project-file";
import { SKILL_MENTION_PATTERN } from "./composer-draft";
import { ImageLightboxContent } from "./image-lightbox-content";
import {
  getProjectFilePathFromHref,
  MarkdownFileLink,
  normalizeProjectFileLinksInMarkdown,
} from "./markdown-file-link";

const isProjectReferenceMentionBoundary = (character: string | undefined) =>
  !character || /\s|[),.;:!?]/.test(character);

const hasInlineProjectReferenceMention = (
  text: string,
  reference: ProjectReference,
) => {
  const mention = `@${reference.path}`;
  let index = text.indexOf(mention);

  while (index !== -1) {
    if (isProjectReferenceMentionBoundary(text.at(index + mention.length))) {
      return true;
    }
    index = text.indexOf(mention, index + mention.length);
  }

  return false;
};

const escapeMarkdownLinkDestination = (value: string) =>
  value.replace(/>/g, "%3E");

const normalizeInlineProjectReferenceMentions = (
  text: string,
  references: ProjectReference[],
) => {
  if (!text || references.length === 0) {
    return text;
  }

  const sortedReferences = [...references].sort(
    (left, right) => right.path.length - left.path.length,
  );
  let output = "";
  let index = 0;

  while (index < text.length) {
    const reference = sortedReferences.find((item) => {
      const mention = `@${item.path}`;
      return (
        text.startsWith(mention, index) &&
        isProjectReferenceMentionBoundary(text.at(index + mention.length))
      );
    });

    if (!reference) {
      output += text[index];
      index += 1;
      continue;
    }

    const mention = `@${reference.path}`;
    output += `[${reference.name}](<${escapeMarkdownLinkDestination(
      reference.path,
    )}>)`;
    index += mention.length;
  }

  return output;
};

const skillNamesByKey = (names: string[]) =>
  new Map(names.map((name) => [name.toLowerCase(), name]));

function* skillMentionsIn(text: string, names: Map<string, string>) {
  if (!names.size) return;
  for (const match of text.matchAll(SKILL_MENTION_PATTERN)) {
    const name = names.get(match[2].toLowerCase());
    if (name) {
      const start = match.index + match[1].length;
      yield { name, start, end: start + match[2].length + 1 };
    }
  }
}

/** Leading and metadata-only skills go above the text. Others render in place. */
export const splitSkillMentions = (text: string, skillMentions: string[]) => {
  const names = skillNamesByKey(skillMentions);
  const badges = new Set<string>();
  const mentioned = new Set<string>();
  let offset = 0;
  let leading = true;
  for (const { name, start, end } of skillMentionsIn(text, names)) {
    mentioned.add(name);
    leading = leading && !text.slice(offset, start).trim();
    if (leading) {
      badges.add(name);
      offset = end;
    }
  }
  for (const name of names.values()) {
    if (!mentioned.has(name)) badges.add(name);
  }
  return { badges: [...badges], text: text.slice(offset).trimStart() };
};

type HastNode = {
  type: string;
  tagName?: string;
  children?: HastNode[];
  value?: string;
  properties?: Record<string, string>;
};

// Transform parsed prose so code samples and link labels keep their literal text.
const rehypeSkillMentions = ({ names }: { names: string[] }) => {
  const byName = skillNamesByKey(names);
  function visit(node: HastNode) {
    if (!node.children || ["a", "code", "pre"].includes(node.tagName ?? "")) {
      return;
    }
    node.children = node.children.flatMap((child) => {
      if (child.type !== "text" || !child.value?.includes("$")) {
        visit(child);
        return child;
      }
      const parts: HastNode[] = [];
      let offset = 0;
      for (const { name, start, end } of skillMentionsIn(child.value, byName)) {
        if (start > offset) {
          parts.push({ type: "text", value: child.value.slice(offset, start) });
        }
        parts.push({
          type: "element",
          tagName: "dream-skill",
          properties: { name },
          children: [],
        });
        offset = end;
      }
      if (!offset) return child;
      if (offset < child.value.length) {
        parts.push({ type: "text", value: child.value.slice(offset) });
      }
      return parts;
    });
  }
  return visit;
};

const MENTION_BADGE_CLASS_NAME =
  "max-w-full gap-1.5 rounded-full border border-info-border bg-info-surface px-2.5 py-1 align-middle font-medium text-info-foreground dark:text-info-foreground";

const SkillBadge = ({ name }: { name: string }) => (
  <Badge className={MENTION_BADGE_CLASS_NAME} variant="secondary">
    <Package className="size-3 shrink-0" />
    <span className="truncate font-mono text-xs">{name}</span>
  </Badge>
);

/** A mentioned file or folder. An image opens beside the chat, where it can. */
const ReferenceBadge = ({
  label,
  reference,
}: {
  label: string;
  reference: ProjectReference;
}) => {
  const t = useTranslations("imagine");
  const image = reference.kind === "file" && isImageFile(reference.path);
  const { deleted, showImage } = useChatImage(image ? reference.path : null);
  if (deleted) {
    return (
      <Badge
        className="max-w-full gap-1.5 align-middle text-muted-foreground"
        title={t("imageDeleted")}
        variant="secondary"
      >
        <ImageOff aria-hidden />
        <span className="truncate font-mono text-xs line-through">{label}</span>
        <span className="sr-only">{t("imageDeleted")}</span>
      </Badge>
    );
  }

  return (
    <Badge
      className={cn(
        MENTION_BADGE_CLASS_NAME,
        showImage && "cursor-pointer outline-none",
      )}
      render={
        showImage ? (
          <button onClick={() => showImage(reference.path)} type="button" />
        ) : undefined
      }
      title={reference.path}
      variant="secondary"
    >
      {reference.kind === "folder" ? (
        <MaterialFolderIcon
          className="size-3.5 shrink-0"
          name={reference.name}
        />
      ) : (
        <MaterialFileIcon className="size-3.5 shrink-0" path={reference.path} />
      )}
      <span className="truncate font-mono text-xs">{label}</span>
    </Badge>
  );
};

/**
 * A link in a user message. With no Files panel to open it in, a mentioned
 * file is a badge, since its link would be plain text.
 */
const UserMessageLink = ({
  references,
  ...props
}: ComponentProps<typeof MarkdownFileLink> & {
  references: ProjectReference[];
}) => {
  const fileProject = useContext(ChatFileProject);
  const path = fileProject
    ? null
    : getProjectFilePathFromHref(props.href, props.projectPath);
  const reference = references.find((item) => item.path === path);

  return reference ? (
    <ReferenceBadge label={reference.name} reference={reference} />
  ) : (
    <MarkdownFileLink {...props} />
  );
};

export const PromptAttachments = () => {
  const assistantT = useTranslations("assistant");
  const attachments = usePromptInputAttachments();

  if (attachments.files.length === 0) {
    return null;
  }

  return (
    <Attachments
      className="w-full shrink-0 basis-full px-3 pt-3"
      variant="inline"
    >
      {attachments.files.map((file) => {
        const isImage =
          file.type === "file" &&
          getMediaCategory(file) === "image" &&
          file.url;

        const attachment = (
          <Attachment
            data={file}
            key={file.id}
            onRemove={() => attachments.remove(file.id)}
          >
            <AttachmentPreview />
            <AttachmentInfo />
            <AttachmentRemove />
          </Attachment>
        );

        if (!isImage) {
          return attachment;
        }

        return (
          <Dialog key={file.id}>
            <DialogTrigger render={<div className="cursor-pointer" />}>
              {attachment}
            </DialogTrigger>
            <ImageLightboxContent
              label={file.filename || assistantT("image")}
              url={file.url}
            />
          </Dialog>
        );
      })}
    </Attachments>
  );
};

const ImageAttachmentPreview = ({
  label,
  url,
}: {
  label: string;
  url: string;
}) => {
  return (
    <Dialog>
      <DialogTrigger
        render={
          <button
            className="max-w-48 cursor-pointer rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            type="button"
          />
        }
      >
        <img
          alt={label}
          className="block max-h-24 w-auto max-w-full rounded-lg object-contain shadow-md"
          src={url}
        />
      </DialogTrigger>
      <ImageLightboxContent label={label} url={url} />
    </Dialog>
  );
};

export const UserMessageContent = ({
  message,
  projectPath,
}: {
  message: UIMessage;
  projectPath: string;
}) => {
  const assistantT = useTranslations("assistant");
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const attachments = parts.flatMap((part) => {
    if (!part || typeof part !== "object" || part.type !== "file") {
      return [];
    }

    const label =
      (typeof part.filename === "string" && part.filename.trim()) ||
      (typeof part.mediaType === "string" && part.mediaType.trim()) ||
      assistantT("attachment");

    const url = typeof part.url === "string" ? part.url : undefined;
    const mediaType =
      typeof part.mediaType === "string" ? part.mediaType : undefined;
    const isImage = mediaType?.startsWith("image/") ?? false;

    return [
      {
        key:
          url ||
          `${label}-${typeof part.mediaType === "string" ? part.mediaType : "file"}`,
        label,
        url,
        isImage,
      },
    ];
  });
  const metadata = message.metadata as
    | { projectReferences?: ProjectReference[]; skillMentions?: string[] }
    | undefined;
  const projectReferences = Array.isArray(metadata?.projectReferences)
    ? metadata.projectReferences
    : [];
  const skillMentions = Array.isArray(metadata?.skillMentions)
    ? metadata.skillMentions.filter(
        (name): name is string => typeof name === "string" && name.length > 0,
      )
    : [];
  const { badges: skillBadges, text } = splitSkillMentions(
    getMessageText(message),
    skillMentions,
  );
  const hasInlineProjectReferences = projectReferences.some((reference) =>
    hasInlineProjectReferenceMention(text, reference),
  );
  const renderedText = hasInlineProjectReferences
    ? normalizeInlineProjectReferenceMentions(text, projectReferences)
    : text;

  return (
    <>
      {skillBadges.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {skillBadges.map((name) => (
            <SkillBadge key={name} name={name} />
          ))}
        </div>
      ) : null}
      {projectReferences.length > 0 && !hasInlineProjectReferences ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {projectReferences.map((reference) => (
            <ReferenceBadge
              key={`${reference.kind}:${reference.path}`}
              label={reference.path}
              reference={reference}
            />
          ))}
        </div>
      ) : null}
      {attachments.length > 0 ? (
        <div className="mb-2 flex flex-wrap gap-2">
          {attachments.map(({ key, label, url, isImage }) =>
            isImage && url ? (
              <ImageAttachmentPreview key={key} label={label} url={url} />
            ) : (
              <Badge
                className="max-w-full gap-1.5 rounded-full bg-muted px-2.5 py-1 font-medium text-foreground"
                key={key}
                variant="secondary"
              >
                <PaperclipIcon className="size-3 shrink-0" />
                <span className="truncate font-mono text-xs">
                  {assistantT("attachedFileLabel", { name: label })}
                </span>
              </Badge>
            ),
          )}
        </div>
      ) : null}
      {text ? (
        <MessageResponse
          components={{
            a: (props) => (
              <UserMessageLink
                {...props}
                projectPath={projectPath}
                references={projectReferences}
              />
            ),
            "dream-skill": ({ name }) => <SkillBadge name={String(name)} />,
          }}
          key={JSON.stringify(skillMentions)}
          lineBreaks
          rehypePlugins={
            skillMentions.length
              ? [[rehypeSkillMentions, { names: skillMentions }]]
              : undefined
          }
        >
          {normalizeProjectFileLinksInMarkdown(renderedText, projectPath)}
        </MessageResponse>
      ) : null}
    </>
  );
};

export const getMessageText = (message: UIMessage) =>
  message.parts
    .flatMap((part) => {
      if (!part || typeof part !== "object" || part.type !== "text") {
        return [];
      }

      const value = typeof part.text === "string" ? part.text.trim() : "";
      return value ? [value] : [];
    })
    .join("\n\n");
