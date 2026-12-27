"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { ArrowLeft, ArrowUpRight, ImagePlus, Loader2, Search } from "lucide-react";

import { emitImageAttach } from "@/lib/chat/input-inject";
import { formatRelativeTime } from "@/lib/format";
import type { GalleryItem } from "@/lib/media/gallery-shared";
import { fetchGalleryImages, galleryKey } from "@/lib/queries/gallery";

/**
 * 对话右栏「图片」Tab（图片画廊方案 §7.1）。
 *
 * 与「我的文档」完全对称：搜索（300ms 防抖）→ 网格 → 内嵌预览。
 * 数据走 `/api/gallery`（服务端读模型收口权限）；默认含草稿（剪藏先入草稿），
 * 卡片用草稿角标标出来。
 *
 * 「引入对话」只把附件 id 交给 InputBar（`emitImageAttach`）——图片本体由
 * 输入栏回源拉取并压缩，本组件不碰对话请求管线，也不自动发送。
 */

const PAGE_TAKE = 40;

export function ChatImageGalleryPanel() {
  const [queryInput, setQueryInput] = useState("");
  // 防抖后的关键词：输入不抖着打接口，300ms 与文档 Tab 一致。
  const [keyword, setKeyword] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  useEffect(() => {
    const timer = window.setTimeout(() => setKeyword(queryInput), 300);
    return () => window.clearTimeout(timer);
  }, [queryInput]);

  const query = useQuery({
    // 右栏用 320 档缩略图（22rem 宽两列），与画廊页的 480 分开缓存。
    queryKey: galleryKey({ q: keyword, thumbWidth: 320 }),
    queryFn: ({ signal }) =>
      fetchGalleryImages({ q: keyword, thumbWidth: 320, take: PAGE_TAKE }, signal),
    staleTime: 30_000,
  });

  const images = query.data?.images ?? [];
  const selected = images.find((item) => item.attachmentId === selectedId) ?? null;

  if (selected) {
    return (
      <ImagePreview
        item={selected}
        onBack={() => setSelectedId(null)}
        onAttach={() =>
          emitImageAttach({
            attachmentId: selected.attachmentId,
            name: selected.originalName,
            mimeType: selected.mime,
            docId: selected.docId,
            docTitle: selected.docTitle,
          })
        }
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="shrink-0 px-3 pb-2">
        <div className="flex items-center gap-1.5 border-b border-foreground/12 pb-1.5 transition-colors focus-within:border-foreground/30">
          <Search className="size-3.5 shrink-0 text-muted-foreground" />
          <input
            value={queryInput}
            onChange={(event) => setQueryInput(event.target.value)}
            placeholder="搜索图片所在文档"
            className="min-w-0 flex-1 border-0 bg-transparent py-1 text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
        {query.isPending ? (
          <p className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" />
            加载中…
          </p>
        ) : null}

        {query.error ? (
          <p className="mx-2 mt-1 rounded-lg border border-destructive/30 bg-destructive/[0.04] px-2 py-1.5 text-2xs text-destructive">
            {query.error.message}
          </p>
        ) : null}

        {!query.isPending && images.length === 0 ? (
          <div className="px-2 py-3 text-xs leading-relaxed text-muted-foreground">
            {keyword.trim() ? (
              <p>没有匹配的图片</p>
            ) : (
              <p>
                还没有图片。剪藏带图文章或上传插图后，它们会汇总到这里。
                <Link
                  href="/docs/gallery"
                  className="ml-1 text-primary underline-offset-2 hover:underline"
                >
                  去图片画廊
                </Link>
              </p>
            )}
          </div>
        ) : null}

        {images.length > 0 ? (
          <>
            <p className="px-2 pb-1.5 pt-1 text-2xs text-muted-foreground">
              共 {query.data?.total ?? images.length} 张 · 点图预览，可引入对话
            </p>
            <ul className="grid grid-cols-2 gap-1.5">
              {images.map((item) => (
                <li key={item.attachmentId}>
                  <button
                    type="button"
                    onClick={() => setSelectedId(item.attachmentId)}
                    title={item.docTitle}
                    className="group relative block w-full overflow-hidden rounded-lg border border-foreground/10 transition hover:border-foreground/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <img
                      src={item.thumbUrl}
                      alt={`${item.docTitle} · ${item.originalName}`}
                      className="aspect-square w-full object-cover"
                      loading="lazy"
                      decoding="async"
                    />
                    {item.inbox ? (
                      <span className="absolute left-1 top-1 rounded bg-card/90 px-1 text-3xs text-muted-foreground">
                        草稿
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    </div>
  );
}

function ImagePreview({
  item,
  onBack,
  onAttach,
}: {
  item: GalleryItem;
  onBack: () => void;
  onAttach: () => void;
}) {
  return (
    <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-6">
      <div className="flex items-center gap-1.5 px-1 py-1.5">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-1 rounded-lg px-1.5 py-1 text-2xs text-muted-foreground transition hover:bg-foreground/[0.05] hover:text-foreground"
        >
          <ArrowLeft className="size-3" aria-hidden />
          返回列表
        </button>
      </div>

      <div className="overflow-hidden rounded-lg border border-foreground/10 bg-secondary/40">
        <img
          src={item.imageUrl}
          alt={`${item.docTitle} · ${item.originalName}`}
          className="max-h-[46vh] w-full object-contain"
        />
      </div>

      <div className="mt-2 space-y-1 px-1">
        <p className="truncate text-xs font-medium text-foreground" title={item.docTitle}>
          {item.docTitle}
          {item.inbox ? (
            <span className="ml-1.5 rounded border border-foreground/15 px-1 text-3xs text-muted-foreground">
              草稿
            </span>
          ) : null}
        </p>
        <p className="truncate text-3xs text-muted-foreground" title={item.originalName}>
          {item.originalName}
          {item.width && item.height ? ` · ${item.width}×${item.height}` : ""} ·{" "}
          {formatRelativeTime(item.createdAt)}
        </p>
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-1.5 px-1 text-2xs">
        <button
          type="button"
          onClick={onAttach}
          className="inline-flex items-center gap-1 rounded-lg bg-foreground px-2 py-1 text-background transition hover:opacity-90"
        >
          <ImagePlus className="size-3" aria-hidden />
          引入对话
        </button>
        <Link
          href={`/docs/${item.docId}`}
          className="inline-flex items-center gap-1 rounded-lg border border-foreground/15 px-2 py-1 text-foreground transition hover:border-foreground/30"
        >
          打开文档
          <ArrowUpRight className="size-3" aria-hidden />
        </Link>
      </div>

      <p className="mt-2 px-1 text-3xs leading-relaxed text-muted-foreground">
        引入后会进入输入框待发送区，并附一条来源文档引用（可手动摘除）；不会自动发送。
      </p>
    </div>
  );
}
