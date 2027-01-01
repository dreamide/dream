import type { ComponentProps } from "react";
import { useMemo } from "react";
import { defaultRemarkPlugins } from "streamdown";
import { MessageResponse } from "@/components/ai-elements/message";
import {
  getProjectFilePathFromHref,
  MarkdownFileLink,
  projectFileHref,
} from "../chat/markdown-file-link";
import { ProjectImage } from "../project-image";
import { resolveDocumentLink } from "./document-link";

type MarkdownNode = { children?: MarkdownNode[]; type: string; url?: string };

/**
 * Points a document's links and images at the Project's files. Done as the
 * document is parsed: the renderer's link rules drop a plain relative path,
 * and cannot know which folder it starts from.
 */
const remarkDocumentLinks = ({ file }: { file: string }) => {
  const visit = (node: MarkdownNode) => {
    if (
      node.type === "link" ||
      node.type === "image" ||
      node.type === "definition"
    ) {
      const target = resolveDocumentLink(node.url, file);
      if (!target) node.url = "#";
      else if (!/^(?:https?|mailto):/i.test(target))
        node.url = projectFileHref(target);
    }
    node.children?.forEach(visit);
  };
  return visit;
};

/** A Markdown file as it reads. */
const MarkdownDocument = ({
  file,
  projectPath,
  text,
}: {
  file: string;
  projectPath: string;
  text: string;
}) => {
  const components = useMemo(
    () => ({
      a: ({ href, ...props }: ComponentProps<"a">) =>
        !href || href.startsWith("#") ? (
          <span>{props.children}</span>
        ) : (
          <MarkdownFileLink {...props} href={href} projectPath={projectPath} />
        ),
      img: ({ alt = "", src }: ComponentProps<"img">) => {
        const image =
          typeof src === "string"
            ? getProjectFilePathFromHref(src, projectPath)
            : null;
        return image ? (
          <ProjectImage
            alt={alt}
            className="my-2 h-72 max-w-full rounded-lg"
            filePath={image}
            preview
            projectPath={projectPath}
          />
        ) : (
          <span className="text-muted-foreground">{alt}</span>
        );
      },
    }),
    [projectPath],
  );
  return (
    <div className="h-full overflow-y-auto px-6 py-4">
      <MessageResponse
        components={components}
        key={file}
        remarkPlugins={[
          ...Object.values(defaultRemarkPlugins),
          [remarkDocumentLinks, { file }],
        ]}
      >
        {text}
      </MessageResponse>
    </div>
  );
};

export default MarkdownDocument;
