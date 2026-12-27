import { Search } from "lucide-react";

import { GalleryIndexNav, findIndexTitle } from "@/components/gallery/GalleryIndexNav";
import { GalleryWorkspace } from "@/components/gallery/GalleryWorkspace";
import { KnowledgeChrome } from "@/components/knowledge/KnowledgeChrome";
import { KnowledgeShell } from "@/components/knowledge/KnowledgeShell";
import { KnowledgeSidebar } from "@/components/knowledge/KnowledgeSidebar";
import { AppShell } from "@/components/layout/AppShell";
import { loadVisibility } from "@/lib/documents/access";
import {
  loadGalleryDocTitle,
  loadGalleryItem,
  loadGalleryPage,
  loadGalleryStats,
  type GalleryScope,
} from "@/lib/media/gallery";
import { galleryHref } from "@/lib/media/gallery-href";
import { redirectToLogin, sessionUser } from "@/lib/session";
import { buildWikiIndexNav } from "@/lib/wiki/index-nav";
import type { WikiNavigationTree } from "@/lib/wiki/index-tree";
import { loadKnowledgeBadges } from "@/lib/wiki/load";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";

/**
 * 图片画廊 `/docs/gallery`（docs/04-知识区与Wiki/图片画廊与对话图片引用方案.md §六）。
 *
 * 知识区第四种镜头：把文档附图当浏览对象，但**不新增图片实体**——
 * 读模型是 `lib/media/gallery.ts`，权限与索引树全部复用现有口径。
 *
 * 整页 RSC 直读库（与 `/docs/all` 同款）：首屏就有内容；「加载更多」、
 * 选中详情这类纯客户端状态交给 `GalleryWorkspace`。筛选全部进 URL。
 */
export const dynamic = "force-dynamic";

const PAGE_SIZE = 48;

export default async function GalleryPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    source?: string;
    inbox?: string;
    sort?: string;
    days?: string;
    idx?: string;
    doc?: string;
    topic?: string;
    focus?: string;
    shared?: string;
    caption?: string;
  }>;
}) {
  const params = await searchParams;
  const q = (params.q ?? "").trim();
  const source = params.source === "clip" || params.source === "upload" ? params.source : null;
  const onlyFormal = params.inbox === "formal";
  const sort = params.sort === "oldest" ? ("oldest" as const) : ("recent" as const);
  const days = params.days === "7" ? (7 as const) : null;
  const rawIdx = (params.idx ?? "").trim();
  const rawDoc = (params.doc ?? "").trim();
  const rawTopic = (params.topic ?? "").trim();
  const focusId = (params.focus ?? "").trim();
  const includeShared = params.shared === "1";
  const captionMissing = params.caption === "missing";

  const user = await sessionUser();
  if (!user) {
    const next = galleryHref({
      q: q || undefined,
      source,
      inbox: onlyFormal ? "formal" : null,
      sort: sort === "oldest" ? "oldest" : null,
      days,
      idx: rawIdx || null,
    });
    return redirectToLogin(next);
  }

  const viewer = await loadVisibility(user.id);
  const [badges, navigation, docInfo, topicInfo] = await Promise.all([
    loadKnowledgeBadges(user.id),
    loadWikiIndexTree(user.id),
    // `?doc=` 深链：校验可见性，不可见 / 不存在就回落到「全部」（不报 404）。
    rawDoc ? loadGalleryDocTitle(rawDoc, viewer) : Promise.resolve(null),
    // `?topic=`：主题卡封面 / 徽标点进来的入口，同样校验可见性。
    rawTopic ? loadGalleryDocTitle(rawTopic, viewer) : Promise.resolve(null),
  ]);
  const indexNav = buildWikiIndexNav(navigation);

  // `?idx=` 只认统一索引树里真实存在的索引节点；非法值回落「全部」。
  const idx = isIndexNode(navigation, rawIdx) ? rawIdx : null;
  const activeIndexTitle = findIndexTitle(indexNav, idx);

  const scope: GalleryScope = {
    viewer,
    includeDrafts: !onlyFormal,
    includeShared,
    captionMissing,
    ...(q ? { q } : {}),
    ...(source ? { source } : {}),
    ...(docInfo ? { docId: docInfo.id } : {}),
    ...(topicInfo ? { topicId: topicInfo.id } : {}),
    ...(idx ? { indexRootId: idx } : {}),
    ...(days ? { from: new Date(Date.now() - days * 24 * 60 * 60 * 1000) } : {}),
  };

  const [page, stats, focusItem] = await Promise.all([
    loadGalleryPage(scope, { take: PAGE_SIZE, sort, withIndexPath: true }),
    loadGalleryStats(scope),
    // `?focus=` 深链：直接打开某张图的详情（右栏），列表仍按当前筛选加载。
    focusId ? loadGalleryItem(focusId, viewer, { withIndexPath: true }) : Promise.resolve(null),
  ]);

  return (
    <AppShell>
      <KnowledgeChrome
        breadcrumb={[{ label: "知识库", href: "/docs/wiki" }, { label: "图片画廊" }]}
        meta={<span className="shrink-0 text-xs text-muted-foreground">{stats.total} 张</span>}
        actions={
          // 搜索走原生 GET：回车即提交，URL 可分享、可后退；隐藏字段保住其它筛选。
          <form action="/docs/gallery" className="relative">
            {source ? <input type="hidden" name="source" value={source} /> : null}
            {onlyFormal ? <input type="hidden" name="inbox" value="formal" /> : null}
            {sort === "oldest" ? <input type="hidden" name="sort" value="oldest" /> : null}
            {days ? <input type="hidden" name="days" value="7" /> : null}
            {idx ? <input type="hidden" name="idx" value={idx} /> : null}
            {docInfo ? <input type="hidden" name="doc" value={docInfo.id} /> : null}
            {topicInfo ? <input type="hidden" name="topic" value={topicInfo.id} /> : null}
            {includeShared ? <input type="hidden" name="shared" value="1" /> : null}
            {captionMissing ? <input type="hidden" name="caption" value="missing" /> : null}
            <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <input
              name="q"
              defaultValue={q}
              placeholder="搜索文档标题或图片说明"
              className="w-40 rounded-lg border border-foreground/12 bg-background/60 py-1.5 pl-7 pr-2 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60 sm:w-56"
            />
          </form>
        }
      />

      <KnowledgeShell
        sidebar={
          <KnowledgeSidebar
            view="gallery"
            indexTree={
              <GalleryIndexNav
                nav={indexNav}
                state={{
                  q: q || undefined,
                  source,
                  inbox: onlyFormal ? "formal" : null,
                  sort: sort === "oldest" ? "oldest" : null,
                  days,
                  idx,
                  doc: docInfo?.id ?? null,
                  topic: topicInfo?.id ?? null,
                  shared: includeShared,
                  captionMissing,
                }}
              />
            }
            badges={badges}
          />
        }
      >
        <GalleryWorkspace
          initialPage={page}
          filters={{
            q,
            source,
            inbox: onlyFormal ? "formal" : "all",
            sort,
            days,
            idx,
            doc: docInfo?.id ?? null,
            docTitle: docInfo?.title ?? null,
            topic: topicInfo?.id ?? null,
            topicTitle: topicInfo?.title ?? null,
            shared: includeShared,
            captionMissing,
          }}
          stats={stats}
          activeIndexTitle={activeIndexTitle}
          initialFocus={focusItem}
        />
      </KnowledgeShell>
    </AppShell>
  );
}

function isIndexNode(navigation: WikiNavigationTree, id: string): boolean {
  if (!id) return false;
  return navigation.nodeById.get(id)?.kind === "index";
}
