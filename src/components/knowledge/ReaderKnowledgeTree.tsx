"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, ChevronLeft, ChevronRight, FileText, FolderTree } from "lucide-react";

import type { ReaderNav } from "@/lib/documents/reader-nav";
import type {
  ReaderTopicRef,
  ReaderTree,
  ReaderTreeIndexNode,
  ReaderTreeNeighbor,
  ReaderTreeTopicNode,
} from "@/lib/documents/reader-tree";
import { cn } from "@/lib/utils";

import { ReaderFlatNav } from "./ReaderFlatNav";

const UNPLACED_KEY = "__unplaced_topics__";

/**
 * 阅读左栏「知识树」：索引 → 子索引 / 主题 → 主题来源文档。
 *
 * 索引可以嵌套，主题只能是叶子；当前路径自动展开。
 * 取不到树（共享文档 / 库里还没有索引与主题）时回退到同目录列表或空状态，
 * 不出现空白页。
 */
export function ReaderKnowledgeTree({
  tree,
  nav,
  docId,
  onNavigate,
}: {
  tree?: ReaderTree;
  nav: ReaderNav;
  docId: string;
  onNavigate?: () => void;
}) {
  const hasTree =
    tree && (tree.roots.length > 0 || tree.unplacedTopics.length > 0);
  if (!hasTree) {
    if (nav.items.length > 0) {
      return <ReaderFlatNav nav={nav} docId={docId} onNavigate={onNavigate} />;
    }
    return <EmptyTree />;
  }
  return <KnowledgeTreeBody tree={tree} nav={nav} docId={docId} onNavigate={onNavigate} />;
}

function KnowledgeTreeBody({
  tree,
  nav,
  docId,
  onNavigate,
}: {
  tree: ReaderTree;
  nav: ReaderNav;
  docId: string;
  onNavigate?: () => void;
}) {
  const hasUnplacedCurrent = tree.unplacedTopics.some(
    (topic) => topic.id === tree.currentTopicId,
  );
  const [expanded, setExpanded] = useState<Set<string>>(
    () => new Set([...tree.currentPath, ...(hasUnplacedCurrent ? [UNPLACED_KEY] : [])]),
  );
  const rootRef = useRef<HTMLDivElement>(null);

  // 切换文档 / 树数据刷新：展开当前路径，并把当前节点滚进左栏可视区。
  useEffect(() => {
    const unplacedCurrent = tree.unplacedTopics.some(
      (topic) => topic.id === tree.currentTopicId,
    );
    setExpanded(
      new Set([...tree.currentPath, ...(unplacedCurrent ? [UNPLACED_KEY] : [])]),
    );
    const frame = requestAnimationFrame(() => {
      rootRef.current
        ?.querySelector<HTMLElement>('[aria-current="page"]')
        ?.scrollIntoView({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [tree]);

  const toggle = (key: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  return (
    <div ref={rootRef} className="space-y-3">
      {tree.unfiled ? (
        <p className="rounded-lg border border-dashed border-foreground/15 px-2 py-2 text-3xs leading-relaxed text-muted-foreground">
          本文档还没有归入已发布的主题。签收主题后，会在这里显示它的层级位置。
        </p>
      ) : null}

      {tree.prev || tree.next ? (
        <div className="grid grid-cols-2 gap-1.5">
          <NeighborCard direction="prev" item={tree.prev} onNavigate={onNavigate} />
          <NeighborCard direction="next" item={tree.next} onNavigate={onNavigate} />
        </div>
      ) : null}

      {tree.alsoIn.length > 0 ? <AlsoIn topics={tree.alsoIn} onNavigate={onNavigate} /> : null}

      <nav aria-label="知识树" className="space-y-0.5">
        {tree.roots.map((index) => (
          <IndexRow
            key={index.id}
            node={index}
            open={expanded.has(index.id)}
            onToggle={() => toggle(index.id)}
            onToggleNode={toggle}
            expanded={expanded}
            currentPath={tree.currentPath}
            docId={docId}
            onNavigate={onNavigate}
          />
        ))}

        {tree.unplacedTopics.length > 0 ? (
          <div className="space-y-0.5">
            <div className="flex items-center gap-0.5">
              <ToggleButton
                open={expanded.has(UNPLACED_KEY)}
                label="未归入索引"
                onClick={() => toggle(UNPLACED_KEY)}
              />
              <span className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-xs font-medium text-muted-foreground">
                <FolderTree className="size-3.5 shrink-0 opacity-60" aria-hidden />
                <span className="truncate">未归入索引</span>
                <span className="ml-auto shrink-0 text-3xs tabular-nums opacity-60">
                  {tree.unplacedTopics.length}
                </span>
              </span>
            </div>
            {expanded.has(UNPLACED_KEY) ? (
              <div className="ml-[9px] space-y-0.5 border-l border-foreground/[0.08] pl-2">
                {tree.unplacedTopics.map((topic) => (
                  <TopicRow
                    key={topic.id}
                    topic={topic}
                    open={expanded.has(topic.id)}
                    onToggle={() => toggle(topic.id)}
                    inPath={tree.currentPath.includes(topic.id)}
                    isCurrent={topic.id === docId}
                    docId={docId}
                    onNavigate={onNavigate}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </nav>

      {tree.unfiled && nav.items.length > 0 ? (
        <div className="border-t border-foreground/[0.08] pt-2">
          <ReaderFlatNav nav={nav} docId={docId} onNavigate={onNavigate} />
        </div>
      ) : null}

      <div className="space-y-0.5 border-t border-foreground/[0.08] pt-2">
        <FooterLink href="/docs/wiki" onNavigate={onNavigate}>
          浏览知识库
        </FooterLink>
        <FooterLink href="/docs/all" onNavigate={onNavigate}>
          全部文档
        </FooterLink>
      </div>
    </div>
  );
}

function IndexRow({
  node,
  open,
  onToggle,
  onToggleNode,
  expanded,
  currentPath,
  docId,
  onNavigate,
}: {
  node: ReaderTreeIndexNode;
  open: boolean;
  onToggle: () => void;
  onToggleNode: (key: string) => void;
  expanded: Set<string>;
  currentPath: string[];
  docId: string;
  onNavigate?: () => void;
}) {
  const inPath = currentPath.includes(node.id);
  const isCurrent = node.id === docId;
  const hasChildren = node.children.length > 0;

  return (
    <div className="space-y-0.5">
      <div className="flex items-center gap-0.5">
        {hasChildren ? (
          <ToggleButton open={open} label={node.title} onClick={onToggle} />
        ) : (
          <span className="size-5 shrink-0" aria-hidden />
        )}
        <Link
          href={`/docs/${node.id}`}
          onClick={onNavigate}
          aria-current={isCurrent ? "page" : undefined}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-xs font-medium transition",
            isCurrent
              ? "bg-brand/10 text-foreground"
              : inPath
                ? "text-foreground"
                : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
          )}
        >
          <FolderTree
            className={cn("size-3.5 shrink-0", inPath ? "text-brand" : "opacity-60")}
            aria-hidden
          />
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
                open={expanded.has(child.id)}
                onToggle={() => onToggleNode(child.id)}
                onToggleNode={onToggleNode}
                expanded={expanded}
                currentPath={currentPath}
                docId={docId}
                onNavigate={onNavigate}
              />
            ) : (
              <TopicRow
                key={child.id}
                topic={child}
                open={expanded.has(child.id)}
                onToggle={() => onToggleNode(child.id)}
                inPath={currentPath.includes(child.id)}
                isCurrent={child.id === docId}
                docId={docId}
                onNavigate={onNavigate}
              />
            ),
          )}
        </div>
      ) : null}
    </div>
  );
}

function TopicRow({
  topic,
  open,
  onToggle,
  inPath,
  isCurrent,
  docId,
  onNavigate,
}: {
  topic: ReaderTreeTopicNode;
  open: boolean;
  onToggle: () => void;
  inPath: boolean;
  isCurrent: boolean;
  docId: string;
  onNavigate?: () => void;
}) {
  const hasChildren = topic.children.length > 0;
  const expandable = hasChildren || topic.elsewhereCount > 0;
  return (
    <div>
      <div className="flex items-center gap-0.5">
        {expandable ? (
          <ToggleButton open={open} label={topic.title} onClick={onToggle} />
        ) : (
          <span className="size-5 shrink-0" aria-hidden />
        )}
        <Link
          href={`/docs/${topic.id}`}
          onClick={onNavigate}
          aria-current={isCurrent ? "page" : undefined}
          className={cn(
            "flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-xs transition",
            isCurrent
              ? "bg-brand/10 font-medium text-foreground"
              : inPath
                ? "text-foreground hover:bg-foreground/[0.04]"
                : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
          )}
        >
          <span className="min-w-0 flex-1 truncate">{topic.title}</span>
          <span className="shrink-0 text-3xs tabular-nums opacity-60">{topic.sourceCount}</span>
        </Link>
      </div>

      {open && hasChildren ? (
        <ul className="ml-[9px] space-y-0.5 border-l border-foreground/[0.08] pl-2">
          {topic.children.map((node) => {
            const current = node.id === docId;
            return (
              <li key={node.id}>
                <Link
                  href={`/docs/${node.id}`}
                  onClick={onNavigate}
                  aria-current={current ? "page" : undefined}
                  className={cn(
                    "flex items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-xs transition",
                    current
                      ? "bg-brand/10 font-medium text-foreground"
                      : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                  )}
                >
                  <FileText className="size-3 shrink-0 opacity-60" aria-hidden />
                  <span className="min-w-0 flex-1 truncate">{node.title}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      ) : null}

      {open && topic.elsewhereCount > 0 ? (
        <p className="ml-[30px] px-1.5 pb-1 text-3xs leading-relaxed text-muted-foreground/70">
          另有 {topic.elsewhereCount} 篇归属其他主题 ·{" "}
          <Link
            href={`/docs/${topic.id}`}
            onClick={onNavigate}
            className="underline-offset-2 hover:text-foreground hover:underline"
          >
            查看主题
          </Link>
        </p>
      ) : null}
    </div>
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
      className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground/70 transition hover:bg-secondary/60 hover:text-foreground"
    >
      {open ? (
        <ChevronDown className="size-3" aria-hidden />
      ) : (
        <ChevronRight className="size-3" aria-hidden />
      )}
    </button>
  );
}

function NeighborCard({
  direction,
  item,
  onNavigate,
}: {
  direction: "prev" | "next";
  item?: ReaderTreeNeighbor;
  onNavigate?: () => void;
}) {
  if (!item) {
    return <span className="rounded-lg border border-dashed border-foreground/10 px-2 py-1.5" />;
  }
  const Icon = direction === "prev" ? ChevronLeft : ChevronRight;
  const label = direction === "prev" ? "上一篇" : "下一篇";
  return (
    <Link
      href={`/docs/${item.id}`}
      onClick={onNavigate}
      title={`${label}：${item.title}`}
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-lg border border-foreground/10 bg-card/60 px-2 py-1.5 text-2xs text-muted-foreground transition hover:border-foreground/25 hover:text-foreground",
        direction === "next" && "flex-row-reverse text-right",
      )}
    >
      <Icon className="size-3 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">
        <span className="block text-3xs text-muted-foreground/70">{label}</span>
        <span className="block truncate">{item.title}</span>
      </span>
    </Link>
  );
}

function AlsoIn({
  topics,
  onNavigate,
}: {
  topics: ReaderTopicRef[];
  onNavigate?: () => void;
}) {
  return (
    <p className="rounded-lg border border-foreground/10 bg-card/60 px-2 py-1.5 text-3xs leading-relaxed text-muted-foreground">
      也属于：
      {topics.map((topic, index) => (
        <span key={topic.id}>
          {index > 0 ? " · " : null}
          <Link
            href={`/docs/${topic.id}`}
            onClick={onNavigate}
            className="underline-offset-2 hover:text-foreground hover:underline"
          >
            {topic.title}
          </Link>
        </span>
      ))}
    </p>
  );
}

function FooterLink({
  href,
  onNavigate,
  children,
}: {
  href: string;
  onNavigate?: () => void;
  children: ReactNode;
}) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      className="flex items-center rounded-lg px-2 py-1.5 text-2xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
    >
      {children}
    </Link>
  );
}

function EmptyTree() {
  return (
    <div className="space-y-2 px-2 py-3 text-3xs leading-relaxed text-muted-foreground">
      <p>还没有可浏览的知识树。</p>
      <p className="text-muted-foreground/70">
        共享文档不展示他人的知识树；自己的文档会在这里按「索引 → 主题 → 文档」展示。
      </p>
      <div className="flex flex-wrap gap-2 pt-1">
        <Link
          href="/docs/wiki"
          className="rounded-lg border border-foreground/12 bg-card px-2 py-1 text-2xs text-foreground transition hover:border-brand/35"
        >
          浏览知识库
        </Link>
        <Link
          href="/docs/all"
          className="rounded-lg border border-foreground/12 bg-card px-2 py-1 text-2xs text-muted-foreground transition hover:border-brand/35 hover:text-foreground"
        >
          全部文档
        </Link>
      </div>
    </div>
  );
}
