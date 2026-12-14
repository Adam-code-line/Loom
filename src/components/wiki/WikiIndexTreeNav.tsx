"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDown, ChevronRight, FolderTree, Inbox } from "lucide-react";

import type { WikiIndexNav, WikiNavIndex, WikiNavTopic } from "@/lib/wiki/index-nav";
import { cn } from "@/lib/utils";

const UNPLACED_KEY = "__wiki_unplaced_topics__";

/**
 * Wiki 左栏「知识目录」：统一索引树的导航投影（Wiki统一索引树方案 §八）。
 *
 * 只展示索引 → 子索引 / 主题，不展开来源文档；主题点开是主题页，
 * 来源清单仍由主题页与全局快照负责。树为空时说明索引尚未建立，
 * 不伪造分类层级。
 */
export function WikiIndexTreeNav({ nav }: { nav: WikiIndexNav }) {
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const keys = new Set(nav.roots.map((node) => node.id));
    // 没有根索引时把「未归入索引」展开，避免左栏只剩一行标题。
    if (nav.roots.length === 0) keys.add(UNPLACED_KEY);
    return keys;
  });

  if (nav.roots.length === 0 && nav.unplacedTopics.length === 0) {
    return (
      <p className="px-2 py-1 text-3xs leading-relaxed text-muted-foreground">
        还没有索引页。签收主题后，可以把它放进索引，知识目录会在这里出现。
      </p>
    );
  }

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div className="space-y-0.5">
      {nav.roots.map((node) => (
        <IndexRow
          key={node.id}
          node={node}
          expanded={expanded}
          onToggle={toggle}
        />
      ))}

      {nav.unplacedTopics.length > 0 ? (
        <div className="space-y-0.5">
          <div className="flex items-center gap-0.5">
            <ToggleButton
              open={expanded.has(UNPLACED_KEY)}
              label="未归入索引"
              onClick={() => toggle(UNPLACED_KEY)}
            />
            <span className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-xs text-muted-foreground">
              <Inbox className="size-3 shrink-0 opacity-60" aria-hidden />
              <span className="truncate">未归入索引</span>
              <span className="ml-auto shrink-0 text-3xs tabular-nums opacity-60">
                {nav.unplacedTopics.length}
              </span>
            </span>
          </div>
          {expanded.has(UNPLACED_KEY) ? (
            <div className="ml-[9px] space-y-0.5 border-l border-foreground/[0.08] pl-2">
              {nav.unplacedTopics.map((topic) => (
                <TopicRow key={topic.id} topic={topic} />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function IndexRow({
  node,
  expanded,
  onToggle,
}: {
  node: WikiNavIndex;
  expanded: Set<string>;
  onToggle: (key: string) => void;
}) {
  const open = expanded.has(node.id);
  const hasChildren = node.children.length > 0;

  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-0.5">
        {hasChildren ? (
          <ToggleButton open={open} label={node.title} onClick={() => onToggle(node.id)} />
        ) : (
          <span className="size-5 shrink-0" aria-hidden />
        )}
        <Link
          href={`/docs/${node.id}`}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-xs text-muted-foreground transition hover:bg-secondary/40 hover:text-foreground"
        >
          <FolderTree className="size-3.5 shrink-0 opacity-60" aria-hidden />
          <span className="truncate">{node.title}</span>
          <span className="ml-auto shrink-0 text-3xs tabular-nums opacity-60">
            {node.topicCount}
          </span>
        </Link>
      </div>

      {open && hasChildren ? (
        <div className="ml-[9px] space-y-0.5 border-l border-foreground/[0.08] pl-2">
          {node.children.map((child) =>
            child.kind === "index" ? (
              <IndexRow
                key={child.id}
                node={child}
                expanded={expanded}
                onToggle={onToggle}
              />
            ) : (
              <TopicRow key={child.id} topic={child} />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

function TopicRow({ topic }: { topic: WikiNavTopic }) {
  return (
    <Link
      href={`/docs/${topic.id}`}
      className="flex min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-xs text-muted-foreground transition hover:bg-secondary/40 hover:text-foreground"
    >
      <span className="min-w-0 flex-1 truncate">{topic.title}</span>
      <span className="shrink-0 text-3xs tabular-nums opacity-60">{topic.sourceCount}</span>
    </Link>
  );
}

function ToggleButton({
  open,
  label,
  onClick,
}: {
  open: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-label={`${open ? "折叠" : "展开"} ${label}`}
      className={cn(
        "grid size-5 shrink-0 place-items-center rounded text-muted-foreground/70 transition",
        "hover:bg-secondary/60 hover:text-foreground",
      )}
    >
      {open ? (
        <ChevronDown className="size-3" aria-hidden />
      ) : (
        <ChevronRight className="size-3" aria-hidden />
      )}
    </button>
  );
}
