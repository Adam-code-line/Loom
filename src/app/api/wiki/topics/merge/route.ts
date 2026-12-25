import { jsonError, readJson, route } from "@/lib/api";
import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { TOPIC_DOC_KIND } from "@/lib/documents/taxonomy";
import { requireUser } from "@/lib/session";
import { effectiveSources } from "@/lib/wiki/topic-duplication";
import { buildMergePreview, mergeTopics } from "@/lib/wiki/merge-topics";

/**
 * /api/wiki/topics/merge —— 主题页合并（主题页重复编译防护与合并方案 §4.5）。
 *
 *   GET  ?from=<被并页>&into=<目标页>   合并预览（来源 / 小节差异，不写库）
 *   POST { fromDocId, intoDocId, force? } 执行合并（人工确认后）
 *
 * 只接受**自己的**正式主题页：合并是正文变更，接收者（共享编辑）不能执行。
 * 被并页保留为重定向页，随时可用 /api/wiki/topics/unmerge 撤销。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PREVIEW_SELECT = {
  id: true,
  title: true,
  content: true,
  sourceDocIds: true,
  createdAt: true,
} as const;

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const url = new URL(req.url);
  const from = url.searchParams.get("from")?.trim() ?? "";
  const into = url.searchParams.get("into")?.trim() ?? "";
  if (!from || !into) return jsonError("缺少 from 或 into");
  if (from === into) return jsonError("不能把主题页并入自己", 422);

  const rows = await prisma.document.findMany({
    where: { ownerId: user.id, id: { in: [from, into] }, docKind: TOPIC_DOC_KIND },
    select: PREVIEW_SELECT,
  });
  const fromRow = rows.find((row) => row.id === from);
  const intoRow = rows.find((row) => row.id === into);
  if (!fromRow || !intoRow) return jsonError("主题页不存在或不属于你", 404);

  const toRef = (row: (typeof rows)[number]) => ({
    id: row.id,
    title: row.title,
    content: row.content,
    sources: effectiveSources({
      sourceDocIds: parseStringArray(row.sourceDocIds),
      content: row.content,
    }),
    createdAt: row.createdAt.getTime(),
  });

  // 预览按用户选择的并入方向（into 作主页面）；picker 的默认规则只用于无指定时的建议。
  const preview = buildMergePreview({
    a: toRef(fromRow),
    b: toRef(intoRow),
    preferredId: into,
  });
  return Response.json({
    preview,
    canonical: { id: intoRow.id, title: intoRow.title, content: intoRow.content },
    redirect: { id: fromRow.id, title: fromRow.title, content: fromRow.content },
  });
});

const FAILURE_STATUS = {
  not_found: 404,
  not_topic: 422,
  draft: 422,
  already_merged: 409,
  same_doc: 422,
  index_node_locked: 409,
} as const;

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{
    fromDocId: string;
    intoDocId: string;
    force: boolean;
  }> | null;
  const fromDocId = typeof body?.fromDocId === "string" ? body.fromDocId.trim() : "";
  const intoDocId = typeof body?.intoDocId === "string" ? body.intoDocId.trim() : "";
  if (!fromDocId || !intoDocId) return jsonError("缺少 fromDocId 或 intoDocId");

  const result = await mergeTopics({
    ownerId: user.id,
    fromDocId,
    intoDocId,
    actorId: user.id,
    force: body?.force === true,
  });
  if (!result.ok) {
    return jsonError(result.message ?? "合并失败", FAILURE_STATUS[result.reason ?? "not_found"]);
  }
  return Response.json({
    ok: true,
    canonicalId: result.canonicalId,
    mergedDocId: result.mergedDocId,
    sources: result.sources,
    appended: result.appended,
    conflicts: result.conflicts,
  });
});
