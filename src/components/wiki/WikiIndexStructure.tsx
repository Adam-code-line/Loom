"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  DndContext,
  DragOverlay,
  PointerSensor,
  useDraggable,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import {
  ChevronDown,
  ChevronRight,
  ChevronUp,
  ExternalLink,
  FileText,
  FolderTree,
  GripVertical,
  Inbox,
  Loader2,
  Lock,
  LockOpen,
  MoveRight,
  Plus,
  RotateCcw,
  Search,
  Sparkles,
  Stethoscope,
} from "lucide-react";
import { toast } from "sonner";

import { formatRelativeTime } from "@/lib/format";
import type {
  WikiStructureAudit,
  WikiStructureChange,
} from "@/lib/wiki/load-index-structure";
import {
  isStructureDescendant,
  structureNodeMap,
  structureSiblings,
  buildStructureHealth,
  type StructureIndexOption,
  type StructureNode,
  type WikiStructureView,
} from "@/lib/wiki/index-structure";
import { cn } from "@/lib/utils";

import { WikiOrganizeButton } from "./WikiOrganizeButton";

const UNPLACED_KEY = "__wiki_unplaced__";

/**
 * 索引结构工作台（索引树可视化维护与自动归位方案 §5.2 / §5.3）。
 *
 * 只保留有真实后端行为的操作：
 *   新建索引 / 归入或移动 / 移出 / 锁定 / 同级排序 / 撤销上一批 / 整理未归入。
 * 树的层级与顺序全部来自统一读模型；成功后 `router.refresh()` 重新取树，
 * 失败只 toast，不在客户端伪造一个「看起来成功了」的树。
 */
export function WikiIndexStructure({
  view,
  audit,
  initialSelectedId,
}: {
  view: WikiStructureView;
  audit: WikiStructureAudit;
  initialSelectedId?: string;
}) {
  const router = useRouter();
  const nodeMap = useMemo(() => structureNodeMap(view), [view]);
  // 结构体检是纯函数：每次拿到新 view 就重算，不额外取数（方案 §七 L2 只读口径）。
  const healthIssues = useMemo(() => buildStructureHealth(view), [view]);
  const [selectedId, setSelectedId] = useState<string | null>(() =>
    resolveInitialSelection(view, initialSelectedId),
  );
  const [expanded, setExpanded] = useState<Set<string>>(() =>
    initialExpanded(view, initialSelectedId),
  );
  const [query, setQuery] = useState("");
  const [busy, setBusy] = useState(false);
  const [creating, setCreating] = useState<{ parentId: string | null } | null>(
    null,
  );
  const [newTitle, setNewTitle] = useState("");
  const [moveOpen, setMoveOpen] = useState(false);
  const [lastBatchId, setLastBatchId] = useState<string | null>(
    audit.latestBatchId,
  );
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [batchTarget, setBatchTarget] = useState("");
  // 中栏直接子节点的多选，与左栏未归入收件箱的 checked 分开：
  // 两处批量上下文不同（移出 / 移动 vs 归入），混在一个集合里会让计数与目标错乱。
  const [childChecked, setChildChecked] = useState<Set<string>>(new Set());
  const [childBatchTarget, setChildBatchTarget] = useState("");

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
  );

  // 外部（另一个标签页 / Agent 任务）改了结构时，撤销按钮跟着刷新后的审计走。
  useEffect(() => {
    setLastBatchId(audit.latestBatchId);
  }, [audit.latestBatchId]);

  // 切换选中节点时清空中栏的子节点多选：上一个索引的勾选不该带到下一个。
  useEffect(() => {
    setChildChecked(new Set());
    setChildBatchTarget("");
  }, [selectedId]);

  // 组件卸载时清掉悬停展开定时器，避免对已卸载组件 setState。
  useEffect(() => () => clearHoverExpand(), []);

  const normalizedQuery = query.trim().toLowerCase();

  // 搜索时把命中节点的祖先展开，用户仍可手动折叠；清空搜索不做反向收缩。
  useEffect(() => {
    if (!normalizedQuery) return;
    setExpanded((prev) => {
      const next = new Set(prev);
      let touched = false;
      for (const node of nodeMap.values()) {
        if (!node.title.toLowerCase().includes(normalizedQuery)) continue;
        if (node.kind === "topic" && node.parentId === null) {
          next.add(UNPLACED_KEY);
          touched = true;
        }
        let parentId = node.parentId;
        while (parentId) {
          if (!next.has(parentId)) {
            next.add(parentId);
            touched = true;
          }
          parentId = nodeMap.get(parentId)?.parentId ?? null;
        }
      }
      return touched ? next : prev;
    });
  }, [normalizedQuery, nodeMap]);

  const visibleRoots = normalizedQuery
    ? filterNodes(view.roots, normalizedQuery)
    : view.roots;
  const visibleUnplaced = normalizedQuery
    ? filterNodes(view.unplaced, normalizedQuery)
    : view.unplaced;
  const selected = selectedId ? (nodeMap.get(selectedId) ?? null) : null;
  const activeNode = activeDragId ? (nodeMap.get(activeDragId) ?? null) : null;
  const checkedUnplaced = view.unplaced.filter((node) => checked.has(node.id));
  const checkedChildren = selected
    ? selected.children.filter((child) => childChecked.has(child.id))
    : [];
  // 批量移动的合法目标：不能是当前父索引（没变化），也不能是任一被选节点本身
  // 或其后代（会成环）。未放置主题没有后代，过滤逻辑对它同样安全。
  const childBatchMoveOptions = selected
    ? view.indexOptions.filter(
        (option) =>
          option.id !== selected.id &&
          !checkedChildren.some(
            (child) =>
              option.id === child.id ||
              isStructureDescendant(option.id, child.id, nodeMap),
          ),
      )
    : [];
  const isEmpty = view.roots.length === 0 && view.unplaced.length === 0;

  async function postJson<T>(url: string, body: unknown): Promise<T> {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => ({}))) as {
      error?: string;
    } & Record<string, unknown>;
    if (!res.ok) throw new Error(data.error ?? "操作失败");
    return data as T;
  }

  async function run(task: () => Promise<void>): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      await task();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "操作失败");
    } finally {
      setBusy(false);
    }
  }

  function expandTo(id: string): void {
    setExpanded((prev) => {
      const next = new Set(prev);
      let current: string | null = id;
      while (current) {
        next.add(current);
        current = nodeMap.get(current)?.parentId ?? null;
      }
      return next;
    });
  }

  function selectNode(id: string): void {
    setSelectedId(id);
    setMoveOpen(false);
    expandTo(id);
  }

  function toggle(id: string): void {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function moveNode(
    node: StructureNode,
    parentId: string | null,
  ): Promise<void> {
    await run(async () => {
      const body: Record<string, unknown> = {
        action: "move",
        documentId: node.id,
        parentId,
      };
      // 未放置节点没有关系行，不能带 base；带了会被判成 stale。
      if (node.placed) {
        body.base = { parentId: node.parentId, position: node.position };
      }
      const result = await postJson<{ changed: boolean; batchId: string }>(
        "/api/wiki/navigation",
        body,
      );
      setMoveOpen(false);
      if (!result.changed) {
        toast.info("位置没有变化");
        return;
      }
      setLastBatchId(result.batchId);
      if (parentId) expandTo(parentId);
      toast.success(
        parentId
          ? `已移入「${nodeMap.get(parentId)?.title ?? "目标索引"}」`
          : "已移出索引",
      );
      router.refresh();
    });
  }

  async function removeNode(node: StructureNode): Promise<void> {
    await run(async () => {
      const result = await postJson<{ changed: boolean; batchId: string }>(
        "/api/wiki/navigation",
        { action: "remove", documentId: node.id },
      );
      if (!result.changed) {
        toast.info("该节点本来就不在索引里");
        return;
      }
      setLastBatchId(result.batchId);
      toast.success(node.kind === "topic" ? "已移出索引" : "已移到根级");
      router.refresh();
    });
  }

  async function toggleLock(node: StructureNode): Promise<void> {
    await run(async () => {
      const result = await postJson<{ changed: boolean; batchId?: string }>(
        "/api/wiki/navigation",
        {
          action: node.locked ? "unlock" : "lock",
          documentId: node.id,
        },
      );
      if (!result.changed) {
        toast.info("锁定状态没有变化");
        return;
      }
      if (result.batchId) setLastBatchId(result.batchId);
      toast.success(node.locked ? "已解除锁定" : "已锁定位置");
      router.refresh();
    });
  }

  async function reorderSibling(
    node: StructureNode,
    direction: -1 | 1,
  ): Promise<void> {
    const siblings = structureSiblings(view, node.id, nodeMap).filter(
      (sibling) => sibling.placed,
    );
    const index = siblings.findIndex((sibling) => sibling.id === node.id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= siblings.length) return;

    const orderedIds = siblings.map((sibling) => sibling.id);
    [orderedIds[index], orderedIds[target]] = [
      orderedIds[target],
      orderedIds[index],
    ];
    await run(async () => {
      const result = await postJson<{ changed: boolean; batchId: string }>(
        "/api/wiki/navigation",
        {
          action: "reorder",
          parentId: node.parentId,
          orderedIds,
        },
      );
      if (!result.changed) {
        toast.info("顺序没有变化");
        return;
      }
      setLastBatchId(result.batchId);
      router.refresh();
    });
  }

  async function createIndex(): Promise<void> {
    const parentId = creating?.parentId ?? null;
    const title = newTitle.trim();
    if (!title) return;
    await run(async () => {
      const result = await postJson<{
        documentId: string;
        batchId: string;
      }>("/api/wiki/index", { title, parentId });
      setCreating(null);
      setNewTitle("");
      setLastBatchId(result.batchId);
      setSelectedId(result.documentId);
      if (parentId) expandTo(parentId);
      toast.success(`已创建索引「${title}」`);
      router.refresh();
    });
  }

  async function autoPlace(): Promise<void> {
    await run(async () => {
      const result = await postJson<{
        placed: number;
        skipped: Array<{ documentId: string; reason: string }>;
        batchId?: string;
      }>("/api/wiki/structure/auto-place", {});
      const unmatched = result.skipped.filter(
        (item) => item.reason === "no-match" || item.reason === "ambiguous",
      ).length;
      if (result.placed > 0 && result.batchId) {
        setLastBatchId(result.batchId);
        toast.success(
          unmatched > 0
            ? `已归入 ${result.placed} 个主题；${unmatched} 个没有唯一匹配的索引，仍在未归入`
            : `已归入 ${result.placed} 个主题`,
        );
        router.refresh();
        return;
      }
      toast.info(
        unmatched > 0
          ? `${unmatched} 个主题没有唯一匹配的已有索引，仍留在未归入`
          : "没有需要自动归入的主题",
      );
    });
  }

  function toggleCheck(id: string): void {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function placeChecked(): Promise<void> {
    const ids = checkedUnplaced.map((node) => node.id);
    const parentId = batchTarget;
    if (ids.length === 0 || !parentId) return;
    // 同一 batchId 让多次 place 成为一批，「撤销上一批」可一起回滚。
    const batchId = newBatchId();
    await run(async () => {
      let placed = 0;
      let firstError: string | null = null;
      for (const documentId of ids) {
        try {
          const result = await postJson<{ changed: boolean }>(
            "/api/wiki/navigation",
            { action: "move", documentId, parentId, batchId },
          );
          if (result.changed) placed += 1;
        } catch (error) {
          firstError ??=
            error instanceof Error ? error.message : "归入失败";
        }
      }
      if (placed === 0) {
        toast.error(firstError ?? "没有可归入的主题");
        return;
      }
      setLastBatchId(batchId);
      setChecked(new Set());
      setBatchTarget("");
      expandTo(parentId);
      toast.success(
        firstError
          ? `已归入 ${placed} 个主题，${ids.length - placed} 个失败`
          : `已归入 ${placed} 个主题`,
      );
      router.refresh();
    });
  }

  function toggleChildCheck(id: string): void {
    setChildChecked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function clearChildChecked(): void {
    setChildChecked(new Set());
    setChildBatchTarget("");
  }

  async function moveCheckedChildren(): Promise<void> {
    const parentId = childBatchTarget;
    if (checkedChildren.length === 0 || !parentId || !selected) return;
    // 同一 batchId 让多次 move 成为一批，「撤销上一批」可一起回滚。
    const batchId = newBatchId();
    await run(async () => {
      let moved = 0;
      let firstError: string | null = null;
      for (const child of checkedChildren) {
        try {
          const result = await postJson<{ changed: boolean }>(
            "/api/wiki/navigation",
            {
              action: "move",
              documentId: child.id,
              parentId,
              batchId,
              // 带 base：被选节点当前都在 selected 下，并发改过时返回 409 让用户刷新。
              base: { parentId: selected.id, position: child.position },
            },
          );
          if (result.changed) moved += 1;
        } catch (error) {
          firstError ??= error instanceof Error ? error.message : "移动失败";
        }
      }
      if (moved === 0) {
        toast.error(firstError ?? "没有可移动的节点");
        return;
      }
      setLastBatchId(batchId);
      clearChildChecked();
      expandTo(parentId);
      toast.success(
        firstError
          ? `已移动 ${moved} 个节点，${checkedChildren.length - moved} 个失败`
          : `已移动 ${moved} 个节点`,
      );
      router.refresh();
    });
  }

  async function removeCheckedChildren(): Promise<void> {
    if (checkedChildren.length === 0) return;
    const batchId = newBatchId();
    await run(async () => {
      let removed = 0;
      let firstError: string | null = null;
      for (const child of checkedChildren) {
        try {
          const result = await postJson<{ changed: boolean }>(
            "/api/wiki/navigation",
            { action: "remove", documentId: child.id, batchId },
          );
          if (result.changed) removed += 1;
        } catch (error) {
          firstError ??= error instanceof Error ? error.message : "移出失败";
        }
      }
      if (removed === 0) {
        toast.error(firstError ?? "没有可移出的节点");
        return;
      }
      setLastBatchId(batchId);
      clearChildChecked();
      toast.success(
        firstError
          ? `已移出 ${removed} 个节点，${checkedChildren.length - removed} 个失败`
          : `已移出 ${removed} 个节点`,
      );
      router.refresh();
    });
  }

  async function undoLastBatch(): Promise<void> {
    if (!lastBatchId) return;
    await run(async () => {
      const result = await postJson<{ restored: number }>(
        "/api/wiki/structure/undo",
        { batchId: lastBatchId },
      );
      setLastBatchId(null);
      toast.success(`已撤销上一批（${result.restored} 处结构变更）`);
      router.refresh();
    });
  }

  // 拖拽时悬停在折叠索引上 600ms 自动展开，方便放进更深的子索引（方案 §5.2）。
  const hoverExpandTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverExpandTarget = useRef<string | null>(null);

  function clearHoverExpand(): void {
    if (hoverExpandTimer.current) {
      clearTimeout(hoverExpandTimer.current);
      hoverExpandTimer.current = null;
    }
    hoverExpandTarget.current = null;
  }

  function onDragOver(event: DragOverEvent): void {
    const activeId = activeDragId;
    if (!activeId) return;
    const overId = event.over ? String(event.over.id) : null;
    const targetId =
      overId && overId.startsWith("drop:") ? overId.slice("drop:".length) : null;
    // 悬停在同一目标上不重置定时器，让 600ms 能累计触发。
    if (targetId === hoverExpandTarget.current) return;
    clearHoverExpand();
    if (!targetId) return;
    const target = nodeMap.get(targetId);
    // 只对折叠的、合法的索引目标展开：非索引、自身、后代、已展开都跳过。
    if (!target || target.kind !== "index") return;
    if (targetId === activeId) return;
    if (isStructureDescendant(targetId, activeId, nodeMap)) return;
    if (expanded.has(targetId)) return;
    hoverExpandTarget.current = targetId;
    hoverExpandTimer.current = setTimeout(() => {
      setExpanded((prev) => {
        const next = new Set(prev);
        next.add(targetId);
        return next;
      });
      hoverExpandTimer.current = null;
      hoverExpandTarget.current = null;
    }, 600);
  }

  function onDragStart(event: DragStartEvent): void {
    clearHoverExpand();
    setActiveDragId(String(event.active.id));
  }

  function onDragEnd(event: DragEndEvent): void {
    clearHoverExpand();
    const activeId = String(event.active.id);
    setActiveDragId(null);
    const overId = event.over ? String(event.over.id) : null;
    if (!overId || !overId.startsWith("drop:")) return;
    const targetId = overId.slice("drop:".length);
    const node = nodeMap.get(activeId);
    if (!node || targetId === activeId) return;
    if (isStructureDescendant(targetId, activeId, nodeMap)) return;
    void moveNode(node, targetId);
  }

  const renderNodes = (
    nodes: readonly StructureNode[],
    depth: number,
    selectable = false,
  ): ReactNode =>
    nodes.map((node) => {
      const open = normalizedQuery ? true : expanded.has(node.id);
      const hasChildren = node.kind === "index" && node.children.length > 0;
      const dropDisabled =
        node.kind !== "index" ||
        !activeNode ||
        node.id === activeNode.id ||
        node.id === activeNode.parentId ||
        isStructureDescendant(node.id, activeNode.id, nodeMap);
      return (
        <StructureRow
          key={node.id}
          node={node}
          depth={depth}
          selected={selectedId === node.id}
          open={open}
          hasChildren={hasChildren}
          dropDisabled={dropDisabled}
          disabled={busy}
          selectable={selectable}
          checked={checked.has(node.id)}
          onCheck={() => toggleCheck(node.id)}
          onSelect={() => selectNode(node.id)}
          onToggle={() => toggle(node.id)}
        >
          {open && hasChildren ? renderNodes(node.children, depth + 1) : null}
        </StructureRow>
      );
    });

  const reorderableSiblings = selected
    ? structureSiblings(view, selected.id, nodeMap).filter(
        (sibling) => sibling.placed,
      )
    : [];
  const reorderIndex = selected
    ? reorderableSiblings.findIndex((sibling) => sibling.id === selected.id)
    : -1;
  const canReorder =
    Boolean(selected?.placed) &&
    reorderableSiblings.length > 1 &&
    reorderableSiblings.length ===
      structureSiblings(view, selected!.id, nodeMap).length;

  const moveTargets = selected
    ? view.indexOptions.filter(
        (option) =>
          option.id !== selected.id &&
          !isStructureDescendant(option.id, selected.id, nodeMap) &&
          option.id !== selected.parentId,
      )
    : [];

  return (
    <>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-base font-semibold tracking-tight text-foreground">
            索引结构
          </h1>
          <p className="mt-1 text-2xs leading-relaxed text-muted-foreground">
            {view.stats.indexCount} 个索引 · {view.stats.topicCount} 个主题 ·{" "}
            {view.stats.unplacedTopicCount} 个未归入。自动归位只放入已有索引，
            不会自动新建索引。
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <WikiOrganizeButton />
          {view.unplaced.length > 0 ? (
            <button
              type="button"
              onClick={() => void autoPlace()}
              disabled={busy}
              className={SECONDARY_BUTTON}
              title="按文件夹名、标签或索引来源键，把未归入主题放进唯一匹配的已有索引"
            >
              <Sparkles className="size-3.5" aria-hidden />
              整理未归入 {view.unplaced.length}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => {
              setNewTitle("");
              setCreating({ parentId: null });
            }}
            disabled={busy}
            className={PRIMARY_BUTTON}
          >
            <Plus className="size-3.5" aria-hidden />
            新建根索引
          </button>
        </div>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(280px,340px)_minmax(0,1fr)] xl:grid-cols-[minmax(280px,340px)_minmax(0,1fr)_264px]">
        {/* 左栏：索引树 */}
        <section className="flex min-h-0 flex-col rounded-xl border border-foreground/10 bg-card/60 shadow-panel">
          <div className="flex items-center gap-2 border-b border-foreground/[0.08] px-3 py-2.5">
            <FolderTree className="size-3.5 text-muted-foreground" aria-hidden />
            <span className="text-xs font-medium text-foreground">索引树</span>
            <span className="ml-auto text-3xs tabular-nums text-muted-foreground">
              {view.stats.indexCount}
            </span>
          </div>
          <div className="border-b border-foreground/[0.08] px-2.5 py-2">
            <label className="relative flex items-center">
              <Search
                className="pointer-events-none absolute left-2 size-3.5 text-muted-foreground"
                aria-hidden
              />
              <input
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索索引或主题"
                className="w-full rounded-lg border border-foreground/12 bg-background/70 py-1.5 pl-7 pr-2 text-2xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
              />
            </label>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {isEmpty ? (
              <div className="px-2 py-8 text-center">
                <FolderTree
                  className="mx-auto size-5 text-muted-foreground/60"
                  aria-hidden
                />
                <p className="mt-2 text-xs text-foreground">还没有索引</p>
                <p className="mt-1 text-3xs leading-relaxed text-muted-foreground">
                  用上方「新建根索引」建一个高层分类。主题签收后会归入已有索引，
                  系统不会为每个主题自动新建索引。
                </p>
              </div>
            ) : visibleRoots.length === 0 && visibleUnplaced.length === 0 ? (
              <p className="px-2 py-6 text-center text-3xs text-muted-foreground">
                没有匹配「{query.trim()}」的索引或主题。
              </p>
            ) : (
              <DndContext
                sensors={sensors}
                onDragStart={onDragStart}
                onDragOver={onDragOver}
                onDragEnd={onDragEnd}
                onDragCancel={() => {
                  clearHoverExpand();
                  setActiveDragId(null);
                }}
              >
                <div className="space-y-0.5">
                  {renderNodes(visibleRoots, 0)}
                </div>

                {visibleUnplaced.length > 0 ? (
                  <div className="mt-2 rounded-lg border border-dashed border-foreground/15 p-1">
                    <button
                      type="button"
                      onClick={() => toggle(UNPLACED_KEY)}
                      aria-expanded={expanded.has(UNPLACED_KEY)}
                      className="flex w-full items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-left text-xs text-muted-foreground transition hover:bg-secondary/40 hover:text-foreground"
                    >
                      {expanded.has(UNPLACED_KEY) ? (
                        <ChevronDown className="size-3 shrink-0" aria-hidden />
                      ) : (
                        <ChevronRight className="size-3 shrink-0" aria-hidden />
                      )}
                      <Inbox className="size-3.5 shrink-0 opacity-70" aria-hidden />
                      <span className="truncate">未归入索引</span>
                      <span className="ml-auto shrink-0 text-3xs tabular-nums opacity-70">
                        {visibleUnplaced.length}
                      </span>
                    </button>
                    {expanded.has(UNPLACED_KEY) ? (
                      <div className="pb-1">
                        {checkedUnplaced.length > 0 ? (
                          <div className="mx-1 mb-1 rounded-lg border border-foreground/12 bg-background/70 p-1.5">
                            <div className="flex items-center justify-between gap-2 text-3xs text-muted-foreground">
                              <span>已选 {checkedUnplaced.length} 个主题</span>
                              <button
                                type="button"
                                onClick={() => setChecked(new Set())}
                                className="transition hover:text-foreground"
                              >
                                清除
                              </button>
                            </div>
                            <div className="mt-1 flex items-center gap-1">
                              <select
                                value={batchTarget}
                                onChange={(event) =>
                                  setBatchTarget(event.target.value)
                                }
                                disabled={busy}
                                className="min-w-0 flex-1 rounded-md border border-foreground/12 bg-card px-1 py-1 text-3xs text-foreground outline-none focus:border-primary/60"
                              >
                                <option value="">归入已有索引…</option>
                                {view.indexOptions.map((option) => (
                                  <option key={option.id} value={option.id}>
                                    {option.path}
                                  </option>
                                ))}
                              </select>
                              <button
                                type="button"
                                onClick={() => void placeChecked()}
                                disabled={busy || !batchTarget}
                                className="shrink-0 rounded-md bg-foreground px-2 py-1 text-3xs font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                              >
                                归入
                              </button>
                            </div>
                          </div>
                        ) : null}
                        <div className="space-y-0.5">
                          {renderNodes(visibleUnplaced, 0, true)}
                        </div>
                      </div>
                    ) : (
                      <p className="px-2 pb-1.5 text-3xs leading-relaxed text-muted-foreground">
                        这些主题还没有父索引，可拖到上方任一索引。
                      </p>
                    )}
                  </div>
                ) : null}

                <DragPreview node={activeNode} />
              </DndContext>
            )}
          </div>
        </section>

        {/* 中栏：选中节点详情 */}
        <section className="min-w-0 rounded-xl border border-foreground/10 bg-card/60 p-4 shadow-panel">
          {selected ? (
            <SelectionDetails
              node={selected}
              view={view}
              nodeMap={nodeMap}
              onSelect={selectNode}
              checked={childChecked}
              onToggleCheck={toggleChildCheck}
              onClearCheck={clearChildChecked}
              batchTarget={childBatchTarget}
              onBatchTargetChange={setChildBatchTarget}
              onBatchMove={() => void moveCheckedChildren()}
              onBatchRemove={() => void removeCheckedChildren()}
              busy={busy}
              batchMoveOptions={childBatchMoveOptions}
            />
          ) : (
            <div className="px-2 py-10 text-center">
              <MoveRight
                className="mx-auto size-5 text-muted-foreground/60"
                aria-hidden
              />
              <p className="mt-2 text-xs text-foreground">从左侧选择一个节点</p>
              <p className="mt-1 text-3xs leading-relaxed text-muted-foreground">
                索引可继续嵌套子索引；主题是叶子，只能归入索引或移出索引。
              </p>
            </div>
          )}
        </section>

        {/* 右栏：操作 + 最近变更 */}
        <aside className="space-y-3 lg:col-span-2 xl:col-span-1 xl:sticky xl:top-20 xl:self-start">
          <section className="rounded-xl border border-foreground/10 bg-card/60 p-3 shadow-panel">
            <h2 className="text-xs font-medium text-foreground">操作</h2>
            {selected ? (
              <div className="mt-2 space-y-1.5">
                {selected.kind === "index" ? (
                  <ActionButton
                    icon={<Plus className="size-3.5" />}
                    label="新建子索引"
                    disabled={busy}
                    onClick={() => {
                      setNewTitle("");
                      setCreating({ parentId: selected.id });
                    }}
                  />
                ) : null}

                {moveTargets.length > 0 ? (
                  <div className="relative">
                    <ActionButton
                      icon={<MoveRight className="size-3.5" />}
                      label="移动到…"
                      disabled={busy}
                      expanded={moveOpen}
                      onClick={() => setMoveOpen((open) => !open)}
                    />
                    {moveOpen ? (
                      <>
                        <button
                          type="button"
                          aria-label="关闭移动菜单"
                          className="fixed inset-0 z-20 cursor-default"
                          onClick={() => setMoveOpen(false)}
                        />
                        <div className="absolute left-0 right-0 z-30 mt-1 max-h-64 overflow-y-auto rounded-xl border border-foreground/12 bg-card p-1 shadow-panel">
                          {moveTargets.map((option) => (
                            <button
                              key={option.id}
                              type="button"
                              disabled={busy}
                              onClick={() => void moveNode(selected, option.id)}
                              className="flex w-full items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-2xs text-foreground transition hover:bg-secondary/60 disabled:opacity-50"
                              style={{ paddingLeft: 8 + option.depth * 10 }}
                            >
                              <FolderTree
                                className="size-3 shrink-0 text-muted-foreground"
                                aria-hidden
                              />
                              <span className="truncate">{option.title}</span>
                              {option.depth > 0 ? (
                                <span className="ml-auto max-w-24 shrink-0 truncate text-3xs text-muted-foreground">
                                  {option.path}
                                </span>
                              ) : null}
                            </button>
                          ))}
                        </div>
                      </>
                    ) : null}
                  </div>
                ) : null}

                {selected.kind === "topic" && selected.parentId ? (
                  <ActionButton
                    icon={<Inbox className="size-3.5" />}
                    label="移出索引"
                    disabled={busy}
                    onClick={() => void removeNode(selected)}
                  />
                ) : selected.kind === "index" && selected.parentId ? (
                  <ActionButton
                    icon={<FolderTree className="size-3.5" />}
                    label="移到根级"
                    disabled={busy}
                    onClick={() => void removeNode(selected)}
                  />
                ) : null}

                {selected.placed ? (
                  <ActionButton
                    icon={
                      selected.locked ? (
                        <LockOpen className="size-3.5" />
                      ) : (
                        <Lock className="size-3.5" />
                      )
                    }
                    label={selected.locked ? "解除锁定" : "锁定位置"}
                    hint={
                      selected.locked
                        ? "自动归位与 Agent 提案会跳过这个位置"
                        : "锁定后自动任务不会移动它，你仍可手动调整"
                    }
                    disabled={busy}
                    onClick={() => void toggleLock(selected)}
                  />
                ) : null}

                {canReorder ? (
                  <div className="grid grid-cols-2 gap-1.5">
                    <ActionButton
                      icon={<ChevronUp className="size-3.5" />}
                      label="上移"
                      disabled={busy || reorderIndex <= 0}
                      onClick={() => void reorderSibling(selected, -1)}
                    />
                    <ActionButton
                      icon={<ChevronDown className="size-3.5" />}
                      label="下移"
                      disabled={
                        busy ||
                        reorderIndex < 0 ||
                        reorderIndex >= reorderableSiblings.length - 1
                      }
                      onClick={() => void reorderSibling(selected, 1)}
                    />
                  </div>
                ) : null}
              </div>
            ) : (
              <p className="mt-1.5 text-3xs leading-relaxed text-muted-foreground">
                选中左侧节点后可移动、锁定或调整同级顺序。
              </p>
            )}

            {lastBatchId ? (
              <button
                type="button"
                onClick={() => void undoLastBatch()}
                disabled={busy}
                title="撤销最近一批结构变更（这些节点之后没有新变更时可用）"
                className={cn(SECONDARY_BUTTON, "mt-3 w-full justify-center")}
              >
                <RotateCcw className="size-3.5" aria-hidden />
                撤销上一批
              </button>
            ) : null}
            {busy ? (
              <p className="mt-2 flex items-center gap-1.5 text-3xs text-muted-foreground">
                <Loader2 className="size-3 animate-spin" aria-hidden />
                正在保存结构…
              </p>
            ) : null}
          </section>

          <section className="rounded-xl border border-foreground/10 bg-card/60 p-3 shadow-panel">
            <h2 className="flex items-center gap-1.5 text-xs font-medium text-foreground">
              <Stethoscope className="size-3.5 text-muted-foreground" aria-hidden />
              结构体检
              <span className="ml-auto text-3xs tabular-nums text-muted-foreground">
                {healthIssues.length}
              </span>
            </h2>
            {healthIssues.length === 0 ? (
              <p className="mt-1.5 text-3xs leading-relaxed text-muted-foreground">
                没有发现空索引、同名索引或未归入堆积。体检只读，不会自动改动结构。
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {healthIssues.map((issue, index) => (
                  <li
                    key={`${issue.kind}-${index}`}
                    className="text-3xs leading-relaxed text-muted-foreground"
                  >
                    {issue.nodeId ? (
                      <button
                        type="button"
                        onClick={() => selectNode(issue.nodeId!)}
                        className="text-left font-medium text-foreground hover:text-brand hover:underline"
                      >
                        {issue.title}
                      </button>
                    ) : (
                      <span className="font-medium text-foreground">{issue.title}</span>
                    )}
                    <p className="mt-0.5">{issue.detail}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="rounded-xl border border-foreground/10 bg-card/60 p-3 shadow-panel">
            <h2 className="text-xs font-medium text-foreground">最近变更</h2>
            {audit.recent.length > 0 ? (
              <ul className="mt-2 space-y-1">
                {audit.recent.map((change) => (
                  <RecentChange
                    key={change.id}
                    change={change}
                    title={nodeMap.get(change.documentId)?.title}
                    onSelect={
                      nodeMap.has(change.documentId)
                        ? () => selectNode(change.documentId)
                        : undefined
                    }
                  />
                ))}
              </ul>
            ) : (
              <p className="mt-1.5 text-3xs leading-relaxed text-muted-foreground">
                还没有结构变更记录。新建索引、移动或锁定后会在这里留下审计。
              </p>
            )}
          </section>
        </aside>
      </div>

      {creating ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="new-index-title"
          className="fixed inset-0 z-50 grid place-items-center bg-background/80 p-4 backdrop-blur-sm"
          onKeyDown={(event) => {
            if (event.key === "Escape") setCreating(null);
          }}
        >
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void createIndex();
            }}
            className="w-full max-w-sm rounded-xl border border-foreground/12 bg-card p-4 shadow-panel"
          >
            <h2
              id="new-index-title"
              className="text-sm font-semibold text-foreground"
            >
              {creating.parentId
                ? `在「${nodeMap.get(creating.parentId)?.title ?? "索引"}」下新建子索引`
                : "新建根索引"}
            </h2>
            <p className="mt-1 text-3xs leading-relaxed text-muted-foreground">
              索引是高于主题的分类。标题建议用「工程」「产品」这类稳定栏目名，
              不要和单个主题同名。
            </p>
            <input
              autoFocus
              value={newTitle}
              onChange={(event) => setNewTitle(event.target.value)}
              maxLength={60}
              placeholder="索引标题"
              className="mt-3 w-full rounded-lg border border-foreground/12 bg-background/70 px-2.5 py-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
            />
            <div className="mt-3 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCreating(null)}
                className={SECONDARY_BUTTON}
              >
                取消
              </button>
              <button
                type="submit"
                disabled={busy || newTitle.trim().length === 0}
                className={PRIMARY_BUTTON}
              >
                {busy ? (
                  <Loader2 className="size-3.5 animate-spin" aria-hidden />
                ) : null}
                创建
              </button>
            </div>
          </form>
        </div>
      ) : null}
    </>
  );
}

/* ------------------------------ 树行 ------------------------------ */

function StructureRow({
  node,
  depth,
  selected,
  open,
  hasChildren,
  dropDisabled,
  disabled,
  selectable = false,
  checked = false,
  onCheck,
  onSelect,
  onToggle,
  children,
}: {
  node: StructureNode;
  depth: number;
  selected: boolean;
  open: boolean;
  hasChildren: boolean;
  dropDisabled: boolean;
  disabled: boolean;
  selectable?: boolean;
  checked?: boolean;
  onCheck?: () => void;
  onSelect: () => void;
  onToggle: () => void;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({
    id: node.id,
    disabled,
  });
  const { setNodeRef: setDropRef, isOver } = useDroppable({
    id: `drop:${node.id}`,
    disabled: disabled || node.kind !== "index" || dropDisabled,
  });

  return (
    <div>
      <div
        ref={setDropRef}
        className={cn(
          "flex items-center gap-0.5 rounded-lg border-l-2 pr-1 transition",
          selected
            ? "border-brand bg-secondary/60"
            : "border-transparent hover:bg-secondary/35",
          isOver && "bg-brand/10 ring-1 ring-inset ring-brand/40",
          isDragging && "opacity-40",
        )}
        style={{ paddingLeft: 2 + depth * 12 }}
      >
        {selectable ? (
          <input
            type="checkbox"
            checked={checked}
            onChange={onCheck}
            aria-label={`选择「${node.title}」`}
            className="size-3 shrink-0 accent-primary"
          />
        ) : null}
        <button
          ref={setNodeRef}
          {...attributes}
          {...listeners}
          type="button"
          aria-label={`拖动「${node.title}」`}
          title="拖到索引行可移入该索引"
          disabled={disabled}
          className="hidden size-5 shrink-0 touch-none cursor-grab place-items-center rounded text-muted-foreground/40 opacity-40 transition hover:bg-secondary/60 hover:text-foreground focus-visible:opacity-100 active:cursor-grabbing disabled:cursor-not-allowed disabled:opacity-20 lg:grid"
        >
          <GripVertical className="size-3" aria-hidden />
        </button>

        {hasChildren ? (
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={open}
            aria-label={`${open ? "折叠" : "展开"}「${node.title}」`}
            className="grid size-5 shrink-0 place-items-center rounded text-muted-foreground/70 transition hover:bg-secondary/60 hover:text-foreground"
          >
            {open ? (
              <ChevronDown className="size-3" aria-hidden />
            ) : (
              <ChevronRight className="size-3" aria-hidden />
            )}
          </button>
        ) : (
          <span className="size-5 shrink-0" aria-hidden />
        )}

        <button
          type="button"
          onClick={onSelect}
          aria-current={selected ? "true" : undefined}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg py-1.5 pr-1 text-left"
        >
          {node.kind === "index" ? (
            <FolderTree className="size-3.5 shrink-0 text-brand" aria-hidden />
          ) : (
            <FileText
              className="size-3.5 shrink-0 text-muted-foreground"
              aria-hidden
            />
          )}
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-xs",
              selected ? "text-foreground" : "text-muted-foreground",
            )}
          >
            {node.title}
          </span>
          {node.locked ? (
            <Lock
              className="size-3 shrink-0 text-muted-foreground"
              aria-label="已锁定"
            />
          ) : null}
          <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
            {node.count}
          </span>
        </button>
      </div>
      {open && hasChildren && children ? <div>{children}</div> : null}
    </div>
  );
}

/* ------------------------------ 中栏详情 ------------------------------ */

function SelectionDetails({
  node,
  view,
  nodeMap,
  onSelect,
  checked,
  onToggleCheck,
  onClearCheck,
  batchTarget,
  onBatchTargetChange,
  onBatchMove,
  onBatchRemove,
  busy,
  batchMoveOptions,
}: {
  node: StructureNode;
  view: WikiStructureView;
  nodeMap: Map<string, StructureNode>;
  onSelect: (id: string) => void;
  /** 中栏直接子节点的勾选集合；与左栏未归入收件箱的批量分开。 */
  checked: Set<string>;
  onToggleCheck: (id: string) => void;
  onClearCheck: () => void;
  batchTarget: string;
  onBatchTargetChange: (value: string) => void;
  onBatchMove: () => void;
  onBatchRemove: () => void;
  busy: boolean;
  batchMoveOptions: StructureIndexOption[];
}) {
  const parent = node.parentId ? nodeMap.get(node.parentId) : null;
  const childIndexes =
    node.kind === "index"
      ? node.children.filter((child) => child.kind === "index")
      : [];
  const childTopics =
    node.kind === "index"
      ? node.children.filter((child) => child.kind === "topic")
      : [];
  const checkedCount = checked.size;
  const checkedHasTopic = node.children.some(
    (child) => child.kind === "topic" && checked.has(child.id),
  );
  const checkedHasIndex = node.children.some(
    (child) => child.kind === "index" && checked.has(child.id),
  );
  // 全是主题 → 移出索引；全是子索引 → 移到根级；混选 → 统称移出。
  const removeLabel =
    checkedHasTopic && !checkedHasIndex
      ? "移出索引"
      : checkedHasIndex && !checkedHasTopic
        ? "移到根级"
        : "移出";

  return (
    <div className="min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          {node.kind === "index" ? (
            <FolderTree className="size-4 shrink-0 text-brand" aria-hidden />
          ) : (
            <FileText
              className="size-4 shrink-0 text-muted-foreground"
              aria-hidden
            />
          )}
          <div className="min-w-0">
            <h2 className="truncate text-sm font-semibold text-foreground">
              {node.title}
            </h2>
            <p className="mt-0.5 truncate text-3xs text-muted-foreground">
              {(view.pathById[node.id] ?? [node.title]).join(" / ")}
            </p>
          </div>
        </div>
        <Link
          href={`/docs/${node.id}`}
          className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1 text-2xs text-muted-foreground transition hover:border-foreground/25 hover:text-foreground"
        >
          打开页面
          <ExternalLink className="size-3" aria-hidden />
        </Link>
      </div>

      <div className="mt-3 flex flex-wrap gap-1.5 text-3xs">
        <Badge>{node.kind === "index" ? "索引" : "主题"}</Badge>
        <Badge>
          {node.kind === "index"
            ? `直属主题 ${node.count} · 全部后代 ${node.totalCount}`
            : `来源文档 ${node.count} 篇`}
        </Badge>
        {node.locked ? <Badge>已锁定</Badge> : null}
        {node.placed ? (
          <Badge>{managedByLabel(node.managedBy)}</Badge>
        ) : (
          <Badge>未登记导航</Badge>
        )}
        {parent ? <Badge>父索引：{parent.title}</Badge> : null}
        {!parent && node.kind === "topic" ? <Badge>未归入索引</Badge> : null}
      </div>

      {node.kind === "index" ? (
        <div className="mt-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-xs font-medium text-foreground">直接子节点</h3>
            <span className="text-3xs text-muted-foreground">
              {childIndexes.length} 个子索引 · {childTopics.length} 个直属主题
            </span>
          </div>

          {checkedCount > 0 ? (
            <div className="mt-2 rounded-lg border border-foreground/12 bg-background/70 p-1.5">
              <div className="flex items-center justify-between gap-2 text-3xs text-muted-foreground">
                <span>已选 {checkedCount} 个直接子节点</span>
                <button
                  type="button"
                  onClick={onClearCheck}
                  className="transition hover:text-foreground"
                >
                  清除
                </button>
              </div>
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                <select
                  value={batchTarget}
                  onChange={(event) =>
                    onBatchTargetChange(event.target.value)
                  }
                  disabled={busy}
                  className="min-w-0 flex-1 rounded-md border border-foreground/12 bg-card px-1 py-1 text-3xs text-foreground outline-none focus:border-primary/60"
                >
                  <option value="">移动到已有索引…</option>
                  {batchMoveOptions.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.path}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={onBatchMove}
                  disabled={busy || !batchTarget}
                  className="shrink-0 rounded-md bg-foreground px-2 py-1 text-3xs font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  移动
                </button>
                <button
                  type="button"
                  onClick={onBatchRemove}
                  disabled={busy}
                  title="主题移回未归入；子索引移到根级"
                  className="shrink-0 rounded-md border border-foreground/12 bg-background/60 px-2 py-1 text-3xs text-foreground transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {removeLabel}
                </button>
              </div>
            </div>
          ) : null}

          {node.children.length > 0 ? (
            <ul className="mt-2 grid gap-1 sm:grid-cols-2">
              {node.children.map((child) => (
                <li key={child.id} className="min-w-0">
                  {/* 复选框与导航按钮平级：点击复选框只切换选中，不触发导航。 */}
                  <div className="flex items-center gap-1">
                    <input
                      type="checkbox"
                      checked={checked.has(child.id)}
                      onChange={() => onToggleCheck(child.id)}
                      aria-label={`选择「${child.title}」`}
                      className="size-3 shrink-0 accent-primary"
                    />
                    <button
                      type="button"
                      onClick={() => onSelect(child.id)}
                      className="flex min-w-0 flex-1 items-center gap-1.5 rounded-lg px-1.5 py-1.5 text-left text-2xs transition hover:bg-secondary/50"
                    >
                      {child.kind === "index" ? (
                        <FolderTree
                          className="size-3 shrink-0 text-brand"
                          aria-hidden
                        />
                      ) : (
                        <FileText
                          className="size-3 shrink-0 text-muted-foreground"
                          aria-hidden
                        />
                      )}
                      <span className="min-w-0 flex-1 truncate text-foreground">
                        {child.title}
                      </span>
                      {child.locked ? (
                        <Lock
                          className="size-3 shrink-0 text-muted-foreground"
                          aria-label="已锁定"
                        />
                      ) : null}
                      <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
                        {child.count}
                      </span>
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-3xs leading-relaxed text-muted-foreground">
              这个索引还没有直属内容。可以新建子索引，或从「未归入索引」里把主题拖进来。
            </p>
          )}
        </div>
      ) : (
        <p className="mt-4 text-3xs leading-relaxed text-muted-foreground">
          主题是叶子节点，不能承载子索引。要调整归属，用右侧「移动到…」或把它拖到索引行。
        </p>
      )}
    </div>
  );
}

/* ------------------------------ 拖拽浮层 ------------------------------ */

/**
 * 拖拽预览挂到 body：树容器是滚动区，不 portal 会被 overflow 裁掉。
 * 首帧（SSR / 水合前）仍原地渲染，避免 createPortal 造成水合差异。
 */
function DragPreview({ node }: { node: StructureNode | null }) {
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);

  const overlay = (
    <DragOverlay dropAnimation={null}>
      {node ? (
        <div className="inline-flex max-w-56 items-center gap-1.5 rounded-lg border border-brand/40 bg-card px-2 py-1.5 text-2xs text-foreground shadow-panel">
          {node.kind === "index" ? (
            <FolderTree className="size-3.5 text-brand" aria-hidden />
          ) : (
            <FileText className="size-3.5 text-muted-foreground" aria-hidden />
          )}
          <span className="truncate">{node.title}</span>
        </div>
      ) : null}
    </DragOverlay>
  );

  return mounted ? createPortal(overlay, document.body) : overlay;
}

/* ------------------------------ 小件 ------------------------------ */

function ActionButton({
  icon,
  label,
  hint,
  disabled,
  expanded,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  hint?: string;
  disabled?: boolean;
  expanded?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-expanded={expanded}
      title={hint}
      className="flex w-full items-center gap-2 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-2xs text-foreground transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span className="shrink-0 text-muted-foreground">{icon}</span>
      <span className="truncate">{label}</span>
    </button>
  );
}

function RecentChange({
  change,
  title,
  onSelect,
}: {
  change: WikiStructureChange;
  title?: string;
  onSelect?: () => void;
}) {
  const content = (
    <>
      <span className="min-w-0 flex-1 truncate">
        {actionLabel(change.action)}
        {title ? ` · ${title}` : ""}
      </span>
      <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">
        {formatRelativeTime(change.createdAt)}
      </span>
    </>
  );

  return (
    <li>
      {onSelect ? (
        <button
          type="button"
          onClick={onSelect}
          className="flex w-full min-w-0 items-center gap-1.5 rounded-lg px-1.5 py-1 text-left text-2xs text-foreground transition hover:bg-secondary/50"
        >
          {content}
        </button>
      ) : (
        <div className="flex min-w-0 items-center gap-1.5 px-1.5 py-1 text-2xs text-muted-foreground">
          {content}
        </div>
      )}
    </li>
  );
}

function Badge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex items-center rounded-md border border-foreground/12 bg-background/60 px-1.5 py-0.5 text-3xs text-muted-foreground">
      {children}
    </span>
  );
}

/* ------------------------------ 纯工具 ------------------------------ */

function resolveInitialSelection(
  view: WikiStructureView,
  focus?: string,
): string | null {
  const map = structureNodeMap(view);
  if (focus && map.has(focus)) return focus;
  return view.roots[0]?.id ?? view.unplaced[0]?.id ?? null;
}

function initialExpanded(
  view: WikiStructureView,
  focus?: string,
): Set<string> {
  const keys = new Set<string>(view.roots.map((node) => node.id));
  if (view.unplaced.length > 0) keys.add(UNPLACED_KEY);
  if (focus) {
    const map = structureNodeMap(view);
    let parentId = map.get(focus)?.parentId ?? null;
    while (parentId) {
      keys.add(parentId);
      parentId = map.get(parentId)?.parentId ?? null;
    }
  }
  return keys;
}

/** 只保留命中节点及其祖先；父索引自身不命中但有命中后代时也保留。 */
function filterNodes(
  nodes: readonly StructureNode[],
  query: string,
): StructureNode[] {
  const result: StructureNode[] = [];
  for (const node of nodes) {
    const children =
      node.kind === "index" ? filterNodes(node.children, query) : [];
    const selfMatch = node.title.toLowerCase().includes(query);
    if (!selfMatch && children.length === 0) continue;
    result.push(children.length === node.children.length ? node : { ...node, children });
  }
  return result;
}

/** 批量操作共用的批次 id；非安全上下文（局域网 http）也能生成。 */
function newBatchId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `batch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

function actionLabel(action: string): string {
  switch (action) {
    case "create-index":
      return "新建索引";
    case "place":
      return "归入索引";
    case "move":
      return "移动";
    case "remove":
      return "移出索引";
    case "reorder":
      return "调整顺序";
    case "lock":
      return "锁定";
    case "unlock":
      return "解锁";
    case "undo":
      return "撤销";
    default:
      return action;
  }
}

function managedByLabel(value: string): string {
  switch (value) {
    case "manual":
      return "手动维护";
    case "auto":
      return "自动归位";
    case "backfill":
      return "首次回填";
    default:
      return value;
  }
}

const PRIMARY_BUTTON =
  "inline-flex items-center gap-1.5 rounded-lg bg-foreground px-2.5 py-1.5 text-2xs font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50";
const SECONDARY_BUTTON =
  "inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-background/60 px-2.5 py-1.5 text-2xs text-foreground transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-50";
