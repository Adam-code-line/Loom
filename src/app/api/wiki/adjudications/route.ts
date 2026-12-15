import { jsonError, readJson, route } from "@/lib/api";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";
import { requireUser } from "@/lib/session";
import { createAgentTask } from "@/lib/agent/queue";
import {
  buildAdjudicationDraftGoal,
  scopeDocIdsForAdjudication,
  validateAdjudicationDecision,
} from "@/lib/wiki/adjudication";
import { loadAdjudications } from "@/lib/wiki/adjudication-load";

/**
 * /api/wiki/adjudications
 *
 *   POST 记录一条待裁决，或在记录的同时派发 `custom` 起草任务。
 *
 * Agent 红线：这里**不写任何 Document**。`draft=true` 也只是建任务，
 * 由 Agent 走 propose_edit 产出待签收提案，人签收前正文不变。
 * 默认不自动派发——只有用户显式点了「让 AI 按我的裁决起草提案」才带 draft。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{
    key: string;
    decision: string;
    note: string;
    draft: boolean;
  }> | null;

  const key = typeof body?.key === "string" ? body.key.trim() : "";
  if (!key || key.length > 200) {
    return jsonError("缺少待裁决标识", 422);
  }

  // 以服务端当前可见集与检测结果为准：客户端只能提交 key + 选项，
  // 不能携带原文 / 文档 id 让服务端照着改（防越权与伪造）。
  const bundle = await loadAdjudications(user.id);
  const item = bundle.items.find((entry) => entry.key === key);
  if (!item) {
    return jsonError("这条待裁决已变化或已处理，请刷新后再看", 404);
  }

  const checked = validateAdjudicationDecision(item.kind, body?.decision, body?.note);
  if (!checked.ok) {
    return jsonError(checked.error, 422);
  }

  const wantsDraft = body?.draft === true;
  if (wantsDraft && checked.decision === "resolved") {
    return jsonError("「保留现状」不需要起草修改", 422);
  }
  if (wantsDraft && !item.draftable) {
    return jsonError("你在相关文档上没有编辑权限，只能记录裁决；要修改请让文档所有者处理", 422);
  }

  let draftTask: { id: string; deduped: boolean } | null = null;
  if (wantsDraft) {
    try {
      const task = await createAgentTask({
        ownerId: user.id,
        kind: "custom",
        goal: buildAdjudicationDraftGoal(item, checked.decision, checked.note),
        scope: { docIds: scopeDocIdsForAdjudication(item) },
        source: "wiki",
      });
      draftTask = { id: task.id, deduped: task.deduped };
    } catch (error) {
      logEvent("wiki.adjudication", {
        outcome: "error",
        stage: "draft_task",
        itemKind: item.kind,
        decision: checked.decision,
        hasNote: checked.note.length > 0,
      });
      return jsonError(
        error instanceof Error ? error.message : "起草任务派发失败",
        422,
      );
    }
  }

  const now = new Date();
  await prisma.wikiAdjudication.upsert({
    where: { ownerId_key: { ownerId: user.id, key: item.key } },
    create: {
      ownerId: user.id,
      key: item.key,
      itemKind: item.kind,
      decision: checked.decision,
      note: checked.note,
      actorId: user.id,
      decidedAt: now,
    },
    update: {
      itemKind: item.kind,
      decision: checked.decision,
      note: checked.note,
      actorId: user.id,
      decidedAt: now,
    },
  });

  // 只记结构：说明（note）与摘录都是用户内容，绝不落日志。
  logEvent("wiki.adjudication", {
    outcome: draftTask ? "draft_dispatched" : "recorded",
    itemKind: item.kind,
    decision: checked.decision,
    hasNote: checked.note.length > 0,
    docs: item.claims.length,
    ...(draftTask ? { taskId: draftTask.id.slice(0, 8) } : {}),
  });

  return Response.json({
    ok: true,
    key: item.key,
    decision: checked.decision,
    ...(draftTask ? { draft: true, taskId: draftTask.id, deduped: draftTask.deduped } : {}),
  });
});
