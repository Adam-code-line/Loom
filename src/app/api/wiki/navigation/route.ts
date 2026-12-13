import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import {
  placeWikiNode,
  removeWikiNode,
  reorderWikiSiblings,
  setWikiNodeLocked,
  type WikiNavigationSource,
} from "@/lib/wiki/index-navigation";
import type { WikiMoveRejection } from "@/lib/wiki/index-tree";

/**
 * POST /api/wiki/navigation —— 导航结构写入（索引树可视化维护与自动归位方案 §6.1）。
 *
 * 六种动作共用一条领域写路径，路由只做参数校验与错误映射：
 *   place / move  → placeWikiNode（同一实现，按是否已有行记 place / move）
 *   remove        → 移出索引（主题回未归入）
 *   reorder       → reorderWikiSiblings（必须提交完整兄弟列表）
 *   lock / unlock → setWikiNodeLocked
 *
 * 所有写入 source = manual、actorId = 当前用户；并发靠 `base` 返回 409 stale。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Body = {
  action?: unknown;
  documentId?: unknown;
  parentId?: unknown;
  position?: unknown;
  orderedIds?: unknown;
  base?: unknown;
  locked?: unknown;
  /** 客户端批量操作共用；用于把多次 place 合成一批，撤销时一起回滚。 */
  batchId?: unknown;
};

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Body | null;
  const action = typeof body?.action === "string" ? body.action : "";
  const documentId =
    typeof body?.documentId === "string" && body.documentId ? body.documentId : "";
  const parentId =
    typeof body?.parentId === "string" && body.parentId ? body.parentId : null;
  const batchId =
    typeof body?.batchId === "string" && body.batchId.length > 0 && body.batchId.length <= 64
      ? body.batchId
      : undefined;
  const source: WikiNavigationSource = "manual";

  if (action === "reorder") {
    if (!Array.isArray(body?.orderedIds) || body.orderedIds.some((id) => typeof id !== "string")) {
      return jsonError("orderedIds 必须是文档 id 数组");
    }
    const result = await reorderWikiSiblings({
      ownerId: user.id,
      parentId,
      orderedIds: body.orderedIds as string[],
      source,
      actorId: user.id,
    });
    if (!result.ok) {
      return jsonError("兄弟列表与当前树不一致，请刷新后重试", 409);
    }
    return Response.json(result);
  }

  if (action === "lock" || action === "unlock") {
    if (!documentId) return jsonError("缺少 documentId");
    const result = await setWikiNodeLocked({
      ownerId: user.id,
      documentId,
      locked: action === "lock",
      actorId: user.id,
    });
    if (!result.ok) return jsonError("该文档还没有导航位置", 404);
    return Response.json(result);
  }

  if (action === "place" || action === "move") {
    if (!documentId) return jsonError("缺少 documentId");
    const base =
      body?.base &&
      typeof body.base === "object" &&
      "parentId" in body.base &&
      "position" in body.base
        ? {
            parentId:
              typeof (body.base as { parentId?: unknown }).parentId === "string"
                ? ((body.base as { parentId: string }).parentId as string)
                : null,
            position: Number((body.base as { position?: unknown }).position),
          }
        : undefined;
    if (base && !Number.isInteger(base.position)) {
      return jsonError("base.position 必须是整数");
    }
    const result = await placeWikiNode({
      ownerId: user.id,
      documentId,
      parentId,
      position: typeof body?.position === "number" ? body.position : undefined,
      base,
      batchId,
      source,
      actorId: user.id,
    });
    if (!result.ok) return navigationError(result.reason);
    return Response.json(result);
  }

  if (action === "remove") {
    if (!documentId) return jsonError("缺少 documentId");
    // 透传客户端 batchId：中栏批量移出与未归入批量归入一样，
    // 多次 remove 共用一批，「撤销上一批」才能整体回滚。
    const result = await removeWikiNode({
      ownerId: user.id,
      documentId,
      source,
      actorId: user.id,
      batchId,
    });
    if (!result.ok) return navigationError(result.reason);
    return Response.json(result);
  }

  return jsonError("action 必须是 place / move / remove / reorder / lock / unlock");
});

function navigationError(reason: WikiMoveRejection | "locked" | "stale"): Response {
  if (reason === "stale") return jsonError("结构已被修改，请刷新后重试", 409);
  if (reason === "locked") return jsonError("该节点已锁定，自动任务不能移动", 409);
  if (reason === "document-missing" || reason === "parent-missing") {
    return jsonError(REASON_MESSAGE[reason], 404);
  }
  return jsonError(REASON_MESSAGE[reason] ?? "导航写入失败", 422);
}

const REASON_MESSAGE: Record<string, string> = {
  "document-missing": "文档不存在",
  draft: "草稿不能进入导航树",
  "not-node-kind": "只有索引与主题可以进入导航树",
  "parent-missing": "目标索引不存在",
  "parent-draft": "目标索引是草稿",
  "parent-not-index": "目标节点不是索引（主题只能是叶子）",
  "cross-owner": "目标索引不属于当前用户",
  "self-parent": "不能把节点挂到自己下面",
  cycle: "不能把节点挂到自己的后代下面",
};
