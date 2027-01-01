import { ChevronRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { type ReactNode, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { ChatConfig } from "@/types/ide";

interface HistoryNode {
  chat: ChatConfig;
  children: HistoryNode[];
  hasActiveChild: boolean;
}

/** The catalog supplies the parent. A task whose parent is outside this history stays reachable. */
function buildChatHistory(
  chats: ChatConfig[],
  query: string,
  activeChatId: string | null,
) {
  const nodes = new Map<string, HistoryNode>();
  for (const chat of chats)
    nodes.set(chat.id, { chat, children: [], hasActiveChild: false });
  const roots: HistoryNode[] = [];
  for (const node of nodes.values()) {
    const parent =
      node.chat.delegatedByChatId && nodes.get(node.chat.delegatedByChatId);
    if (parent) parent.children.push(node);
    else roots.push(node);
  }

  const include = (node: HistoryNode, ancestorMatches: boolean): boolean => {
    const { chat } = node;
    const matches = ancestorMatches || chat.title.toLowerCase().includes(query);
    node.children = node.children.filter((child) => include(child, matches));
    node.hasActiveChild = node.children.some(
      (child) => child.chat.id === activeChatId || child.hasActiveChild,
    );
    return (
      node.children.length > 0 ||
      (matches &&
        (chat.messageCount > 0 ||
          chat.pinned ||
          !!chat.delegatedByChatId ||
          !!chat.schedule))
    );
  };
  return roots.filter((node) => include(node, false));
}

export function ChatHistoryList({
  chats,
  query,
  activeChatId,
  emptyLabel,
  groupOf,
  renderChat,
}: {
  chats: ChatConfig[];
  query: string;
  activeChatId: string | null;
  emptyLabel: string | null;
  /**
   * Puts top-level chats under headings. `chats` must already be in heading
   * order: a heading starts wherever the key changes.
   */
  groupOf?: (chat: ChatConfig) => { key: string; label: string };
  renderChat: (
    chat: ChatConfig,
    options: { disclosure: ReactNode; reserveDisclosureSpace: boolean },
  ) => ReactNode;
}) {
  const t = useTranslations("projects");
  const search = query.trim().toLowerCase();
  const roots = useMemo(
    () => buildChatHistory(chats, search, activeChatId),
    [chats, search, activeChatId],
  );
  const hasGroups = roots.some((node) => node.children.length > 0);
  const [expanded, setExpanded] = useState(
    new Map<string, { open: boolean; activeChatId: string | null }>(),
  );
  const [searchGroups, setSearchGroups] = useState<{
    search: string;
    expanded: Map<string, boolean>;
  }>();
  const searchOverrides =
    searchGroups?.search === search ? searchGroups.expanded : undefined;

  const renderNode = (
    { chat, children: tasks, hasActiveChild }: HistoryNode,
    nested: boolean,
  ) => {
    const choice = expanded.get(chat.id);
    const open = search
      ? (searchOverrides?.get(chat.id) ?? true)
      : choice?.open ||
        (hasActiveChild && choice?.activeChatId !== activeChatId);
    const label = t("subagentChatsFor", { name: chat.title });
    const disclosure = tasks.length > 0 && (
      <Button
        aria-expanded={open}
        aria-label={label}
        title={label}
        className="text-muted-foreground"
        onClick={() => {
          if (search)
            setSearchGroups({
              search,
              expanded: new Map(searchOverrides).set(chat.id, !open),
            });
          else
            setExpanded(
              new Map(expanded).set(chat.id, {
                open: !open,
                activeChatId,
              }),
            );
        }}
        size="icon-xs"
        type="button"
        variant="ghost"
      >
        <ChevronRight
          aria-hidden="true"
          className={open ? "size-4 rotate-90" : "size-4"}
        />
      </Button>
    );
    return (
      <li key={chat.id} className="min-w-0">
        {renderChat(chat, {
          disclosure,
          reserveDisclosureSpace: tasks.length > 0 || (!nested && hasGroups),
        })}
        {tasks.length > 0 && open && (
          <ul className="ms-4 mt-1 space-y-1 border-s border-border ps-2">
            {tasks.map((task) => renderNode(task, true))}
          </ul>
        )}
      </li>
    );
  };

  if (roots.length && groupOf) {
    const sections: {
      id: string;
      key: string;
      label: string;
      nodes: HistoryNode[];
    }[] = [];
    const seen = new Map<string, number>();
    for (const node of roots) {
      const group = groupOf(node.chat);
      const last = sections.at(-1);
      if (last?.key === group.key) {
        last.nodes.push(node);
        continue;
      }
      // Keyed by heading, so a heading's rows keep their elements (and
      // focus) when another chat joins or leaves it; a heading that comes
      // back out of order gets a key of its own.
      const repeat = seen.get(group.key) ?? 0;
      seen.set(group.key, repeat + 1);
      sections.push({
        ...group,
        id: repeat ? `${group.key}:${repeat}` : group.key,
        nodes: [node],
      });
    }
    return (
      <div className="space-y-4">
        {sections.map((section) => (
          <section aria-label={section.label} key={section.id}>
            <h3 className="px-2 pb-1 font-medium text-muted-foreground text-xs">
              {section.label}
            </h3>
            <ul className="space-y-1">
              {section.nodes.map((node) => renderNode(node, false))}
            </ul>
          </section>
        ))}
      </div>
    );
  }

  return roots.length ? (
    <ul className="space-y-1">
      {roots.map((node) => renderNode(node, false))}
    </ul>
  ) : emptyLabel !== null ? (
    <p className="flex min-h-32 items-center justify-center p-4 text-center text-muted-foreground text-sm">
      {emptyLabel}
    </p>
  ) : null;
}
