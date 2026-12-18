import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import type { BundledLanguage } from "shiki";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockFilename,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ai-elements/code-block";
import { cn } from "@/lib/utils";

type ToolCode = { code: string; label: string; language: BundledLanguage };

const ToolCodeSection = ({
  code,
  label,
  language,
  maxHeightClassName,
}: ToolCode & { maxHeightClassName?: string }) => {
  const commonT = useTranslations("common");
  return (
    <CodeBlock
      className={cn(
        maxHeightClassName,
        "rounded-none border-0 [&_pre]:text-xs",
        maxHeightClassName &&
          "flex flex-col [&>div:last-child]:min-h-0 [&>div:last-child]:flex-1",
      )}
      code={code}
      language={language}
      style={{ contentVisibility: "visible" }}
    >
      <CodeBlockHeader className="shrink-0 border-0 bg-transparent px-3 pt-2 pb-1 text-[12px]">
        <CodeBlockTitle>
          <CodeBlockFilename>{label}</CodeBlockFilename>
        </CodeBlockTitle>
        <CodeBlockActions>
          <CodeBlockCopyButton
            aria-label={`${commonT("copy")} ${label}`}
            className="h-7 w-7 [&_svg]:size-3"
          />
        </CodeBlockActions>
      </CodeBlockHeader>
    </CodeBlock>
  );
};

export function ToolCodePanel({
  input,
  output,
}: {
  input?: (ToolCode & { unbounded?: boolean }) | null;
  output?: ToolCode | null;
}) {
  if (!input && !output) return null;
  return (
    <div className="overflow-hidden rounded-md border bg-background">
      {input && (
        <ToolCodeSection
          {...input}
          maxHeightClassName={input.unbounded ? undefined : "max-h-64"}
        />
      )}
      {input && output && <div className="border-t" />}
      {output && <ToolCodeSection {...output} maxHeightClassName="max-h-96" />}
    </div>
  );
}

export function ToolOutputSection({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2 rounded-md bg-surface-50 p-3 dark:bg-surface-900">
      <h4 className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
        {title}
      </h4>
      {children}
    </div>
  );
}

export function ToolOutputError({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2 rounded-md bg-destructive-surface-muted p-3">
      <h4 className="font-medium text-destructive text-xs uppercase tracking-wide">
        {title}
      </h4>
      <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-destructive text-xs">
        {children}
      </pre>
    </div>
  );
}
