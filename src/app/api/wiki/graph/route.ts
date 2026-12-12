import { prisma } from "@/lib/db";
import { route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { buildWikiGraph } from "@/lib/wiki/graph";
import { loadTopicIndex } from "@/lib/wiki/load";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import { buildTopicGraph } from "@/lib/wiki/topic-graph";

/**
 * GET /api/wiki/graph —— 知识图谱数据（智库可感知方案 阶段二 +
 * 主题视图与分层知识图谱方案 §5.6）。
 *
 *   - `view=topics`（默认）：分层主题图，主题外层 + 文档内层；
 *   - `view=docs`：旧的文档平铺图（文档层模式，行为不变）；
 *   - `include=doc-links`：主题图额外带上文档间四类边（默认不算，首屏更轻）。
 *
 * 节点 = 用户自己的文档（最近 500 篇）；边全部由真实字段派生，派生规则见
 * `src/lib/wiki/graph.ts` 与 `src/lib/wiki/topic-graph.ts`。只读聚合，无写库。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** 节点上限：WebGL 画 500 节点 60fps 无压力，再多先按最近更新截断。 */
const NODE_LIMIT = 500;

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const view = url.searchParams.get("view") === "docs" ? "docs" : "topics";
  const includeDocLinks = url.searchParams.get("include") === "doc-links";

  // 主题层默认不需要文档间边：只有文档层模式或显式开关才查全量图数据。
  const needsDocGraph = view === "docs" || includeDocLinks;

  if (!needsDocGraph) {
    const [bundle, navigation] = await Promise.all([
      loadTopicIndex(user.id),
      loadWikiIndexTree(user.id),
    ]);
    return Response.json(
      buildTopicGraph({
        index: bundle.index,
        docs: bundle.docs,
        indexes: bundle.indexes,
        topicLinks: bundle.topicLinks,
        navigation,
      }),
    );
  }

  const rows = await prisma.document.findMany({
    where: { ownerId: user.id },
    orderBy: { updatedAt: "desc" },
    take: NODE_LIMIT,
    select: {
      id: true,
      title: true,
      summary: true,
      docKind: true,
      inbox: true,
      sourceDocIds: true,
      tags: true,
      aiTags: true,
      docEmbedding: true,
    },
  });

  // 双链边（P3）：派生表里两端都在本图节点集的 resolved 行。
  const ids = new Set(rows.map((r) => r.id));
  const explicitLinks = await prisma.documentLink.findMany({
    where: {
      resolved: true,
      sourceId: { in: [...ids] },
      targetId: { in: [...ids] },
    },
    select: { sourceId: true, targetId: true },
    take: 2000,
  });
  const links = explicitLinks.filter(
    (link): link is { sourceId: string; targetId: string } => link.targetId !== null,
  );
  const docGraph = buildWikiGraph(
    rows.map((row) => ({
      id: row.id,
      title: row.title,
      summary: row.summary,
      docKind: row.docKind,
      inbox: row.inbox,
      sourceDocIds: row.sourceDocIds,
      tags: row.tags,
      aiTags: row.aiTags,
      docEmbedding: row.docEmbedding,
    })),
    { explicitLinks: links },
  );

  if (view === "docs") return Response.json(docGraph);

  const [bundle, navigation] = await Promise.all([
    loadTopicIndex(user.id),
    loadWikiIndexTree(user.id),
  ]);
  return Response.json(
    buildTopicGraph({
      index: bundle.index,
      docs: bundle.docs,
      indexes: bundle.indexes,
      topicLinks: bundle.topicLinks,
      docLinks: docGraph.links,
      navigation,
    }),
  );
});
