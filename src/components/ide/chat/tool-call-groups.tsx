import type { UIMessage } from "ai";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  EyeIcon,
  FileTextIcon,
  FolderIcon,
  GlobeIcon,
  ListChecksIcon,
  type LucideIcon,
  NetworkIcon,
  PackageIcon,
  PenLineIcon,
  SearchIcon,
  TerminalIcon,
  TriangleAlertIcon,
  WrenchIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { memo, useState } from "react";
import type { Messages } from "@/i18n/messages";
import { cn } from "@/lib/utils";
import {
  AgentChip,
  ListFilesChip,
  ManageTaskChip,
  McpToolChip,
  OrchestrationChip,
  ReadFileChip,
  RunCommandChip,
  SearchInFilesChip,
  SkillChip,
  TaskOutputChip,
  WebFetchChip,
  WriteFileChip,
} from "../assistant-message";
import {
  CHIP_BUTTON_BASE_CLASSES,
  CHIP_ENTER_ANIMATION_CLASS,
  type ChipTone,
  getChipToneClasses,
  useChipAnimate,
} from "../assistant-message/shared";
import {
  type ChipToolKind,
  getChipToolKind,
  type ToolLikePart,
} from "../assistant-message-tools";

export type ToolApprovalResponder = (response: {
  id: string;
  approved: boolean;
  reason?: string;
  scope?: "once" | "session";
}) => void;

type ToolChipItem = {
  index: number;
  part: UIMessage["parts"][number];
};

type ToolChipRenderContext = {
  addToolApprovalResponse: ToolApprovalResponder;
  /**
   * The message's command parts at their indexes, null elsewhere, where a
   * write chip looks for its diff. Kept the same array while those parts
   * hold, so a streaming message does not redraw every write chip.
   */
  commandParts: readonly (UIMessage["parts"][number] | null)[];
  expandToolCalls: boolean;
  messageId: string;
  projectPath: string;
};

export const getMessagePartKey = (
  messageId: string,
  part: Record<string, unknown>,
  index: number,
): string => {
  const partId =
    (typeof part.id === "string" && part.id) ||
    (typeof part.toolCallId === "string" && part.toolCallId) ||
    (typeof part.providerExecutedId === "string" && part.providerExecutedId);

  if (partId) {
    return `${messageId}-${part.type ?? "part"}-${partId}-${index}`;
  }

  return `${messageId}-${part.type ?? "part"}-${index}`;
};

const TOOL_GROUP_META: Record<
  ChipToolKind,
  {
    Icon: LucideIcon;
    labelKey: keyof Messages["assistant"]["toolGroup"];
    tone: ChipTone;
  }
> = {
  agent: {
    Icon: BotIcon,
    labelKey: "agent",
    tone: "slate",
  },
  command: {
    Icon: TerminalIcon,
    labelKey: "command",
    tone: "lime",
  },
  list: {
    Icon: FolderIcon,
    labelKey: "list",
    tone: "blue",
  },
  manageTask: {
    Icon: ListChecksIcon,
    labelKey: "manageTask",
    tone: "amber",
  },
  mcp: {
    Icon: NetworkIcon,
    labelKey: "mcp",
    tone: "teal",
  },
  orchestration: {
    Icon: BotIcon,
    labelKey: "orchestration",
    tone: "slate",
  },
  read: {
    Icon: EyeIcon,
    labelKey: "read",
    tone: "emerald",
  },
  search: {
    Icon: SearchIcon,
    labelKey: "search",
    tone: "blue",
  },
  skill: {
    Icon: PackageIcon,
    labelKey: "skill",
    tone: "sky",
  },
  taskOutput: {
    Icon: FileTextIcon,
    labelKey: "taskOutput",
    tone: "amber",
  },
  toolSearch: {
    Icon: WrenchIcon,
    labelKey: "toolSearch",
    tone: "slate",
  },
  webFetch: {
    Icon: GlobeIcon,
    labelKey: "webFetch",
    tone: "cyan",
  },
  write: {
    Icon: PenLineIcon,
    labelKey: "write",
    tone: "violet",
  },
};

/**
 * One tool call's chip. Memoized: a chip redraws when its own part changes,
 * not each time the message around it streams.
 */
const ToolChip = memo(
  ({
    addToolApprovalResponse,
    commandParts,
    expandToolCalls,
    index,
    part,
    projectPath,
  }: {
    addToolApprovalResponse: ToolApprovalResponder;
    /** Only for a write chip; see ToolChipRenderContext. */
    commandParts?: ToolChipRenderContext["commandParts"];
    expandToolCalls: boolean;
    index: number;
    part: UIMessage["parts"][number];
    projectPath: string;
  }) => {
    const chipPart = part as ToolLikePart;
    const chipToolKind = getChipToolKind(chipPart);

    if (chipToolKind === "orchestration") {
      return (
        <OrchestrationChip
          part={chipPart}
          defaultExpanded={expandToolCalls}
          onToolApproval={addToolApprovalResponse}
        />
      );
    }

    if (chipToolKind === "command") {
      return (
        <RunCommandChip
          defaultExpanded={expandToolCalls}
          onToolApproval={addToolApprovalResponse}
          part={chipPart}
        />
      );
    }
    if (chipToolKind === "agent") {
      return <AgentChip defaultExpanded={expandToolCalls} part={chipPart} />;
    }
    if (chipToolKind === "read") {
      return (
        <ReadFileChip
          defaultExpanded={expandToolCalls}
          part={chipPart}
          projectPath={projectPath}
        />
      );
    }
    if (chipToolKind === "list") {
      return (
        <ListFilesChip
          defaultExpanded={expandToolCalls}
          part={chipPart}
          projectPath={projectPath}
        />
      );
    }
    if (chipToolKind === "write") {
      return (
        <WriteFileChip
          defaultExpanded={expandToolCalls}
          messageParts={commandParts}
          onToolApproval={addToolApprovalResponse}
          part={chipPart}
          partIndex={index}
          projectPath={projectPath}
        />
      );
    }
    if (chipToolKind === "mcp") {
      return (
        <McpToolChip
          defaultExpanded={expandToolCalls}
          onToolApproval={addToolApprovalResponse}
          part={chipPart}
        />
      );
    }
    if (chipToolKind === "taskOutput") {
      return (
        <TaskOutputChip defaultExpanded={expandToolCalls} part={chipPart} />
      );
    }
    if (chipToolKind === "manageTask") {
      return (
        <ManageTaskChip defaultExpanded={expandToolCalls} part={chipPart} />
      );
    }
    if (chipToolKind === "skill") {
      return (
        <SkillChip
          defaultExpanded={expandToolCalls}
          onToolApproval={addToolApprovalResponse}
          part={chipPart}
        />
      );
    }
    if (chipToolKind === "toolSearch") {
      return (
        <SearchInFilesChip defaultExpanded={expandToolCalls} part={chipPart} />
      );
    }
    if (chipToolKind === "webFetch") {
      return (
        <WebFetchChip
          defaultExpanded={expandToolCalls}
          onToolApproval={addToolApprovalResponse}
          part={chipPart}
        />
      );
    }

    return (
      <SearchInFilesChip defaultExpanded={expandToolCalls} part={chipPart} />
    );
  },
);
ToolChip.displayName = "ToolChip";

const renderToolChip = (
  { index, part }: ToolChipItem,
  {
    addToolApprovalResponse,
    commandParts,
    expandToolCalls,
    messageId,
    projectPath,
  }: ToolChipRenderContext,
) => (
  <ToolChip
    addToolApprovalResponse={addToolApprovalResponse}
    commandParts={
      getChipToolKind(part as ToolLikePart) === "write"
        ? commandParts
        : undefined
    }
    expandToolCalls={expandToolCalls}
    index={index}
    key={getMessagePartKey(messageId, part as Record<string, unknown>, index)}
    part={part}
    projectPath={projectPath}
  />
);

export const ToolChipRow = ({
  context,
  group,
}: {
  context: ToolChipRenderContext;
  group: ToolChipItem[];
}) => (
  <div className="my-1.5 flex flex-wrap items-start gap-2">
    {group.map((item) => renderToolChip(item, context))}
  </div>
);

type ToolGroupSummary =
  | {
      count: number;
      kind: ChipToolKind;
      running: boolean;
      type: "tool";
    }
  | {
      count: number;
      type: "error";
    };
type ToolSummary = Extract<ToolGroupSummary, { type: "tool" }>;
type ErrorSummary = Extract<ToolGroupSummary, { type: "error" }>;

const hasToolPartError = (part: ToolLikePart) =>
  Boolean(part.errorText) || part.state === "output-error";

const isToolPartRunning = (part: ToolLikePart) =>
  part.state === "input-available" ||
  part.state === "input-streaming" ||
  part.state === "approval-requested";

export const summarizeToolGroup = (group: ToolChipItem[]) => {
  const summaries: ToolGroupSummary[] = [];
  const summaryByKind = new Map<ChipToolKind, ToolSummary>();
  let errorSummary: ErrorSummary | null = null;

  for (const item of group) {
    const chipPart = item.part as ToolLikePart;
    const kind = getChipToolKind(chipPart);
    if (!kind) {
      continue;
    }

    if (hasToolPartError(chipPart)) {
      if (errorSummary) {
        errorSummary.count += 1;
        continue;
      }

      errorSummary = {
        count: 1,
        type: "error",
      };
      summaries.push(errorSummary);
      continue;
    }

    const running = isToolPartRunning(chipPart);
    const existing = summaryByKind.get(kind);
    if (existing) {
      existing.count += 1;
      if (running) {
        existing.running = true;
      }
      continue;
    }

    const summary: ToolSummary = {
      count: 1,
      kind,
      running,
      type: "tool",
    };
    summaryByKind.set(kind, summary);
    summaries.push(summary);
  }

  return summaries;
};

const isWebFetchOnlyGroup = (group: ToolChipItem[]) =>
  group.length > 0 &&
  group.every((item) => getChipToolKind(item.part) === "webFetch");

export const ToolCallGroup = ({
  context,
  group,
}: {
  context: ToolChipRenderContext;
  group: ToolChipItem[];
}) => {
  const assistantT = useTranslations("assistant");
  const [expanded, setExpanded] = useState(false);
  const animate = useChipAnimate();
  const summaries = summarizeToolGroup(group);

  if (isWebFetchOnlyGroup(group)) {
    return <ToolChipRow context={context} group={group} />;
  }

  if (summaries.length === 0) {
    return <ToolChipRow context={context} group={group} />;
  }

  return (
    <div className="my-1.5 space-y-2">
      <button
        aria-expanded={expanded}
        aria-label={assistantT("toggleToolCalls", {
          action: expanded ? assistantT("collapse") : assistantT("expand"),
          count: group.length,
        })}
        className="grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-2 rounded-md text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-surface-400 dark:focus-visible:ring-surface-500"
        onClick={() => setExpanded((current) => !current)}
        type="button"
      >
        <span className="flex min-w-0 flex-wrap items-center gap-2">
          {summaries.map((summary) => {
            const isErrorSummary = summary.type === "error";
            const { Icon, labelKey, tone } = isErrorSummary
              ? {
                  Icon: TriangleAlertIcon,
                  labelKey: "error" as const,
                  tone: "stone" as const,
                }
              : TOOL_GROUP_META[summary.kind];
            const label = assistantT(`toolGroup.${labelKey}`);

            return (
              <span
                className={cn(
                  CHIP_BUTTON_BASE_CLASSES,
                  animate && CHIP_ENTER_ANIMATION_CLASS,
                  !isErrorSummary && summary.running && "animate-pulse",
                  getChipToneClasses(tone, isErrorSummary),
                  "pointer-events-none font-mono tabular-nums",
                )}
                key={isErrorSummary ? "error" : summary.kind}
                title={assistantT("toolCallCount", {
                  count: summary.count,
                  label,
                })}
              >
                <Icon className="size-3.5 shrink-0" />
                <span className="font-medium">{summary.count}</span>
              </span>
            );
          })}
        </span>
        {expanded ? (
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>
      {expanded ? (
        <div className="mt-2 space-y-2 border-border border-l pl-2">
          <ToolChipRow context={context} group={group} />
        </div>
      ) : null}
    </div>
  );
};
