"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, ImageOff, ImagePlus, Images, Loader2 } from "lucide-react";

import { GalleryMasonry } from "@/components/gallery/GalleryMasonry";
import { GalleryImage } from "@/components/gallery/GalleryImage";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { emitImageAttach } from "@/lib/chat/input-inject";
import { formatRelativeTime } from "@/lib/format";
import type { GalleryItem, GalleryStats } from "@/lib/media/gallery-shared";
import { galleryHref, type GalleryUrlState } from "@/lib/media/gallery-href";
import { fetchGalleryImages, galleryKey, type GalleryQueryResult } from "@/lib/queries/gallery";
import { cn } from "@/lib/utils";

/**
 * 图片画廊主区（`/docs/gallery`）：瀑布流 + 筛选 + 详情。
 *
 * 数据：服务端首屏直读库（RSC 传入 `initialPage`），「加载更多」走客户端
 * 游标分页（TanStack Query），筛选状态全部由 URL 承担——本组件不发明筛选状态。
 *
 * 布局：xl 三栏的右信息栏在这里内部实现（左栏由 KnowledgeShell 提供），
 * 因为「选中哪张图」是客户端状态，而 KnowledgeShell 的 rail 是静态插槽。
 */

/** 一页图片的查询参（与 API 对齐）。 */
interface WorkspaceFilters {
  q: string;
  source: "clip" | "upload" | null;
  inbox: "all" | "formal";
  sort: "recent" | "oldest";
  days: 7 | null;
  idx: string | null;
  /** 只看某篇文档（文档页「本文 N 张图」入口）。 */
  doc: string | null;
  docTitle: string | null;
  /** 只看某主题页的来源文档附图（主题卡封面 / 徽标入口）。 */
  topic: string | null;
  topicTitle: string | null;
  /** 含团队共享（默认只看自己）。 */
  shared: boolean;
  /** 只看缺描述的图（P3 体检入口）。 */
  captionMissing: boolean;
}

export function GalleryWorkspace({
  initialPage,
  filters,
  stats,
  activeIndexTitle,
  initialFocus,
}: {
  initialPage: GalleryQueryResult;
  filters: WorkspaceFilters;
  stats: GalleryStats;
  activeIndexTitle?: string;
  /** `?focus=` 深链预选的图（可能不在首屏列表里，详情仍需可看）。 */
  initialFocus?: GalleryItem | null;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(
    initialFocus?.attachmentId ?? null,
  );

  const query = useInfiniteQuery({
    queryKey: [
      ...galleryKey({
        q: filters.q,
        inbox: filters.inbox,
        source: filters.source ?? undefined,
        doc: filters.doc,
        topic: filters.topic,
        shared: filters.shared,
        captionMissing: filters.captionMissing,
      }),
      filters.sort,
    ],
    queryFn: ({ pageParam, signal }) =>
      fetchGalleryImages(
        {
          q: filters.q,
          inbox: filters.inbox,
          source: filters.source ?? undefined,
          doc: filters.doc,
          topic: filters.topic,
          shared: filters.shared,
          captionMissing: filters.captionMissing,
          sort: filters.sort,
          cursor: pageParam,
          take: 48,
        },
        signal,
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
    initialData: { pages: [initialPage], pageParams: [null] },
  });

  const items = useMemo(
    () => query.data?.pages.flatMap((page) => page.images) ?? [],
    [query.data],
  );
  const total = query.data?.pages[0]?.total ?? initialPage.total;
  const selected =
    items.find((item) => item.attachmentId === selectedId) ??
    (selectedId && selectedId === initialFocus?.attachmentId ? initialFocus : null);

  // 滚动到底自动续页（提前 400px 预取）；按钮保留为兜底与键盘可达入口。
  const sentinelRef = useRef<HTMLDivElement>(null);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = query;
  useEffect(() => {
    const node = sentinelRef.current;
    if (!node || !hasNextPage) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries[0]?.isIntersecting && !isFetchingNextPage) void fetchNextPage();
      },
      { rootMargin: "400px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);

  const state: GalleryUrlState = {
    q: filters.q || undefined,
    source: filters.source,
    inbox: filters.inbox === "formal" ? "formal" : null,
    sort: filters.sort === "oldest" ? "oldest" : null,
    days: filters.days,
    idx: filters.idx,
    doc: filters.doc,
    topic: filters.topic,
    shared: filters.shared,
    captionMissing: filters.captionMissing,
  };

  return (
    <div className="grid gap-6 xl:grid-cols-[minmax(0,1fr)_288px]">
      <div className="min-w-0">
        <div className="mb-4 flex flex-wrap items-center gap-1.5 text-2xs print:hidden">
          <FilterChip
            href={galleryHref({ ...state, source: filters.source === "clip" ? null : "clip" })}
            active={filters.source === "clip"}
          >
            剪藏
          </FilterChip>
          <FilterChip
            href={galleryHref({ ...state, source: filters.source === "upload" ? null : "upload" })}
            active={filters.source === "upload"}
          >
            上传
          </FilterChip>
          <FilterChip
            href={galleryHref({ ...state, days: filters.days === 7 ? null : 7 })}
            active={filters.days === 7}
          >
            近 7 天
          </FilterChip>
          <FilterChip
            href={galleryHref({
              ...state,
              inbox: filters.inbox === "formal" ? null : "formal",
            })}
            active={filters.inbox === "formal"}
            title="默认包含草稿：剪藏先入草稿区"
          >
            仅正式
          </FilterChip>
          <FilterChip
            href={galleryHref({ ...state, shared: !filters.shared })}
            active={filters.shared}
            title="包含团队成员共享给我的文档里的图"
          >
            含共享
          </FilterChip>
          <FilterChip
            href={galleryHref({ ...state, captionMissing: !filters.captionMissing })}
            active={filters.captionMissing}
            title="只看还没有描述的图（体检提醒的来源）"
          >
            缺描述
          </FilterChip>
          {filters.doc && filters.docTitle ? (
            <FilterChip href={galleryHref({ ...state, doc: null })} active important>
              {`本文档：${filters.docTitle}`}
            </FilterChip>
          ) : null}
          {filters.topic && filters.topicTitle ? (
            <FilterChip href={galleryHref({ ...state, topic: null })} active important>
              {`主题：${filters.topicTitle}`}
            </FilterChip>
          ) : null}
          {activeIndexTitle ? (
            <FilterChip href={galleryHref({ ...state, idx: null })} active important>
              {activeIndexTitle}
            </FilterChip>
          ) : null}
          <span className="ml-auto flex items-center gap-2 text-muted-foreground">
            <span className="tabular-nums">共 {total} 张</span>
            <Link
              href={galleryHref({ ...state, sort: filters.sort === "oldest" ? null : "oldest" })}
              className={cn(
                "rounded border px-1.5 py-0.5 transition",
                filters.sort === "oldest"
                  ? "border-brand/40 bg-brand/10 text-brand"
                  : "border-foreground/12 bg-card hover:border-foreground/25 hover:text-foreground",
              )}
            >
              {filters.sort === "oldest" ? "最早优先" : "最新优先"}
            </Link>
          </span>
        </div>

        {items.length === 0 ? (
          <GalleryEmpty
            hasFilters={Boolean(
              filters.q ||
                filters.source ||
                filters.days ||
                filters.idx ||
                filters.doc ||
                filters.topic ||
                filters.shared ||
                filters.captionMissing ||
                filters.inbox === "formal",
            )}
          />
        ) : (
          <GalleryMasonry
            items={items}
            selectedId={selectedId}
            onSelect={(item) => setSelectedId(item.attachmentId)}
          />
        )}

        {query.hasNextPage ? (
          <div ref={sentinelRef} className="mt-6 flex justify-center print:hidden">
            <button
              type="button"
              onClick={() => void query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
              className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/15 px-3 py-1.5 text-xs text-foreground transition hover:border-foreground/30 disabled:opacity-60"
            >
              {query.isFetchingNextPage ? <Loader2 className="size-3.5 animate-spin" /> : null}
              加载更多
            </button>
          </div>
        ) : null}
      </div>

      {/* 右信息栏（客户区内部）：未选中 = 图库概览；选中 = 图片详情。 */}
      <aside className="hidden min-w-0 xl:block print:hidden">
        <div className="sticky top-[var(--knowledge-sticky-top,122px)] max-h-[calc(100dvh_-_var(--knowledge-sticky-top,122px))] space-y-4 overflow-y-auto overscroll-contain pb-4 scrollbar-hidden">
          {selected ? (
            <GalleryDetail item={selected} related={relatedOf(selected, items)} />
          ) : (
            <GalleryOverview stats={stats} />
          )}
        </div>
      </aside>

      {/* 窄屏：点图打开灯箱（图片 + 信息 + 打开文档）。 */}
      <Dialog open={Boolean(selected)} onOpenChange={(open) => (!open ? setSelectedId(null) : null)}>
        <DialogContent className="max-w-3xl p-3 sm:p-4">
          <DialogTitle className="sr-only">{selected?.docTitle ?? "图片详情"}</DialogTitle>
          {selected ? <GalleryDetail item={selected} related={relatedOf(selected, items)} compact /> : null}
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** 同文档的其它图（详情「相关图片」）：只从已加载条目里取，不额外请求。 */
function relatedOf(selected: GalleryItem, items: GalleryItem[]): GalleryItem[] {
  return items
    .filter((item) => item.docId === selected.docId && item.attachmentId !== selected.attachmentId)
    .slice(0, 4);
}

function FilterChip({
  href,
  active,
  important,
  title,
  children,
}: {
  href: string;
  active: boolean;
  important?: boolean;
  title?: string;
  children: React.ReactNode;
}) {
  return (
    <Link
      href={href}
      title={title}
      aria-pressed={active}
      className={cn(
        "inline-flex items-center gap-1 rounded-lg border px-2 py-1 transition",
        active
          ? "border-brand/40 bg-brand/10 text-brand"
          : "border-foreground/12 bg-card text-muted-foreground hover:border-foreground/25 hover:text-foreground",
      )}
    >
      {children}
      {important ? <span aria-hidden>×</span> : null}
    </Link>
  );
}

/** 未选中时的图库概览：总数与剪藏 / 上传占比（数字全部来自读模型）。 */
function GalleryOverview({ stats }: { stats: GalleryStats }) {
  return (
    <section className="rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel">
      <h2 className="flex items-center gap-1.5 text-2xs font-medium text-foreground">
        <Images className="size-3.5 text-muted-foreground" aria-hidden />
        图库概览
      </h2>
      <dl className="mt-2.5 space-y-1 text-2xs">
        <div className="flex items-baseline justify-between gap-2 rounded-lg bg-secondary/40 px-2 py-1">
          <dt className="text-muted-foreground">全部图片</dt>
          <dd className="tabular-nums text-foreground">{stats.total}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-2 rounded-lg bg-secondary/40 px-2 py-1">
          <dt className="text-muted-foreground">剪藏配图</dt>
          <dd className="tabular-nums text-foreground">{stats.clip}</dd>
        </div>
        <div className="flex items-baseline justify-between gap-2 rounded-lg bg-secondary/40 px-2 py-1">
          <dt className="text-muted-foreground">上传 / 文档图</dt>
          <dd className="tabular-nums text-foreground">{stats.upload}</dd>
        </div>
      </dl>
      <p className="mt-2.5 text-3xs leading-relaxed text-muted-foreground">
        点一张图查看来源文档与索引路径；草稿图带「草稿」角标。
      </p>
    </section>
  );
}

/**
 * 图片描述编辑（P2）：生成 / 保存 / 拒绝三种动作，与后端
 * `POST /api/attachments/<id>/caption` 一一对应。
 *
 * 治理口径（与标签一致）：AI 只填空、不覆盖；人改即冻结；拒绝后不再生成。
 * 成功后用 `invalidateQueries` 前缀刷新画廊列表——卡片与详情共用同一份读模型。
 */
function CaptionEditor({ item }: { item: GalleryItem }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(item.caption ?? "");
  const [busy, setBusy] = useState<"generate" | "save" | "reject" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // 切换图片 / 列表刷新后同步本地草稿。
  useEffect(() => {
    setDraft(item.caption ?? "");
    setError(null);
  }, [item.attachmentId, item.caption]);

  const call = async (action: "generate" | "save" | "reject") => {
    setBusy(action);
    setError(null);
    try {
      const res = await fetch(`/api/attachments/${item.attachmentId}/caption`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(
          action === "save" ? { action, caption: draft } : { action },
        ),
      });
      const data = (await res.json().catch(() => null)) as
        | { caption?: string | null; error?: string }
        | null;
      if (!res.ok) {
        setError(data?.error ?? "操作失败，请重试");
        return;
      }
      if (typeof data?.caption === "string") setDraft(data.caption);
      if (action === "reject") setDraft("");
      void queryClient.invalidateQueries({ queryKey: ["gallery-image"] });
    } catch {
      setError("网络异常，请重试");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-1.5">
      <p className="flex items-center gap-1.5 text-3xs text-muted-foreground">
        图片描述
        {item.captionEdited ? <span>· 已人工锁定</span> : null}
        {item.captionRejected ? <span>· 已拒绝自动描述</span> : null}
      </p>
      <textarea
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        rows={2}
        maxLength={120}
        placeholder="一句话说明这张图，方便以后搜到它"
        className="w-full resize-none rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
      />
      <div className="flex flex-wrap items-center gap-1.5 text-2xs">
        {!item.caption ? (
          <button
            type="button"
            onClick={() => void call("generate")}
            disabled={busy !== null}
            className="inline-flex items-center gap-1 rounded-lg border border-foreground/15 px-2 py-1 text-foreground transition hover:border-foreground/30 disabled:opacity-60"
          >
            {busy === "generate" ? "生成中…" : "AI 生成描述"}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => void call("save")}
          disabled={busy !== null || draft.trim().length === 0}
          className="inline-flex items-center gap-1 rounded-lg border border-foreground/15 px-2 py-1 text-foreground transition hover:border-foreground/30 disabled:opacity-60"
        >
          {busy === "save" ? "保存中…" : "保存描述"}
        </button>
        {item.caption ? (
          <button
            type="button"
            onClick={() => void call("reject")}
            disabled={busy !== null}
            className="inline-flex items-center gap-1 rounded-lg px-2 py-1 text-muted-foreground transition hover:text-destructive disabled:opacity-60"
          >
            拒绝并清空
          </button>
        ) : null}
      </div>
      {error ? <p className="text-3xs text-destructive">{error}</p> : null}
    </div>
  );
}

function GalleryDetail({
  item,
  related,
  compact,
}: {
  item: GalleryItem;
  related: GalleryItem[];
  compact?: boolean;
}) {
  const [attached, setAttached] = useState(false);
  const sizeText = item.width && item.height ? `${item.width}×${item.height}` : "尺寸未知";

  /** 引入对话 = 放进输入框待发送区（不自动发送）；来源文档引用由输入栏自动附带。 */
  const attach = () => {
    emitImageAttach({
      attachmentId: item.attachmentId,
      name: item.originalName,
      mimeType: item.mime,
      docId: item.docId,
      docTitle: item.docTitle,
      ...(item.caption ? { caption: item.caption } : {}),
    });
    setAttached(true);
    window.setTimeout(() => setAttached(false), 2000);
  };

  return (
    <div className={cn("space-y-3", compact ? null : "rounded-xl border border-foreground/10 bg-card/70 p-3.5 shadow-panel")}>
      <div className="overflow-hidden rounded-lg bg-secondary/40">
        {/* 灯箱和右栏都看原图：缩略图只用于网格。 */}
        <GalleryImage
          src={item.imageUrl}
          alt={`${item.docTitle} · ${item.originalName}`}
          imageClassName="max-h-[52vh] object-contain"
          width={item.width}
          height={item.height}
          loading="eager"
        />
      </div>

      <div className="min-w-0 space-y-1">
        <p className="flex items-center gap-1.5 text-xs font-medium text-foreground">
          <span className="truncate" title={item.docTitle}>
            {item.docTitle}
          </span>
          {item.inbox ? (
            <span className="shrink-0 rounded border border-foreground/15 px-1 text-3xs text-muted-foreground">
              草稿
            </span>
          ) : null}
        </p>
        <p className="truncate text-3xs text-muted-foreground" title={item.originalName}>
          {item.originalName} · {sizeText} · {formatBytes(item.size)}
        </p>
        <p className="text-3xs text-muted-foreground">
          加入于 {formatRelativeTime(item.createdAt)}
          {item.indexPath.length > 0
            ? ` · ${item.indexPath.map((crumb) => crumb.title).join(" / ")}`
            : ""}
        </p>
      </div>

      <CaptionEditor item={item} />

      <div className="flex flex-wrap items-center gap-1.5 text-2xs">
        <button
          type="button"
          onClick={attach}
          className="inline-flex items-center gap-1 rounded-lg bg-foreground px-2 py-1 text-background transition hover:opacity-90"
        >
          <ImagePlus className="size-3" aria-hidden />
          {attached ? "已放入输入框" : "引入对话"}
        </button>
        <Link
          href={`/docs/${item.docId}`}
          className="inline-flex items-center gap-1 rounded-lg border border-foreground/15 px-2 py-1 text-foreground transition hover:border-foreground/30"
        >
          打开文档
          <ArrowUpRight className="size-3" aria-hidden />
        </Link>
        {/* 问问 AI：只预挂图片与来源引用，不自动发送（方案 §7.2 / P1）。 */}
        <Link
          href={`/c/new?image=${item.attachmentId}`}
          className="inline-flex items-center gap-1 rounded-lg border border-foreground/15 px-2 py-1 text-foreground transition hover:border-foreground/30"
        >
          问问 AI
        </Link>
        <a
          href={item.imageUrl}
          download={item.originalName}
          className="inline-flex items-center gap-1 rounded-lg border border-foreground/15 px-2 py-1 text-foreground transition hover:border-foreground/30"
        >
          下载原图
        </a>
        {item.sourceUrl ? (
          <a
            href={item.sourceUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-foreground/15 px-2 py-1 text-muted-foreground transition hover:border-foreground/30 hover:text-foreground"
          >
            原文
            <ArrowUpRight className="size-3" aria-hidden />
          </a>
        ) : null}
      </div>

      {related.length > 0 ? (
        <div>
          <p className="text-3xs font-medium text-muted-foreground">同文档其它图 · {related.length}</p>
          <div className="mt-1.5 grid grid-cols-4 gap-1.5">
            {related.map((image) => (
              <a
                key={image.attachmentId}
                href={image.imageUrl}
                target="_blank"
                rel="noreferrer"
                className="overflow-hidden rounded-md border border-foreground/10"
                title={image.originalName}
              >
                <GalleryImage
                  src={image.thumbUrl}
                  alt={image.originalName}
                  imageClassName="aspect-square object-cover"
                />
              </a>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}

function GalleryEmpty({ hasFilters }: { hasFilters: boolean }) {
  return (
    <div className="rounded-2xl border border-dashed border-foreground/15 p-10 text-center">
      <ImageOff className="mx-auto size-5 text-muted-foreground" />
      {hasFilters ? (
        <div className="mt-3 space-y-3 text-sm text-muted-foreground">
          <p>这个筛选组合下没有图片</p>
          <Link
            href="/docs/gallery"
            className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/15 px-3 py-1.5 text-xs text-foreground transition hover:border-foreground/30"
          >
            清除全部筛选
          </Link>
        </div>
      ) : (
        <div className="mt-3 space-y-3 text-sm text-muted-foreground">
          <p>还没有图片。剪藏带图文章或上传插图后，它们会汇总到这里。</p>
          <div className="flex flex-wrap items-center justify-center gap-2 text-xs">
            <Link
              href="/docs/all"
              className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/15 px-3 py-1.5 text-foreground transition hover:border-foreground/30"
            >
              去全部文档
            </Link>
            <Link
              href="/docs/wiki"
              className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/15 px-3 py-1.5 text-foreground transition hover:border-foreground/30"
            >
              去知识库首页
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}

function formatBytes(size: number): string {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${Math.round(size / 1024)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
