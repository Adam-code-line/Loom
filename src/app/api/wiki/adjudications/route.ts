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
 *   POST 按文档记录一条待裁决（整篇未决条目一起落去重记录），
 *        或在记录的同时派发 `custom` 起草任务。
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
    docId: string;
    decision: string;
    note: string;
    draft: boolean;
  }> | null;

  const docId = typeof body?.docId === "string" ? body.docId.trim() : "";
  if (!docId || docId.length > 200) {
    return jsonError("缺少待裁决文档", 422);
  }

  // 以服务端当前可见集与重算结果为准：客户端只能提交 docId + 选项，
  // 不能携带原文 / 条目 key 让服务端照着改（防越权与伪造）。
  const bundle = await loadAdjudications(user.id);
  const group = bundle.items.find((entry) => entry.docId === docId);
  if (!group || group.entries.length === 0) {
    return jsonError("这篇文档的待确认已变化或已处理，请刷新后再看", 404);
  }

  const checked = validateAdjudicationDecision(body?.decision, body?.note);
  if (!checked.ok) {
    return jsonError(checked.error, 422);
  }

  const wantsDraft = body?.draft === true;
  if (wantsDraft && checked.decision === "resolved") {
    return jsonError("「保留现状」不需要起草修改", 422);
  }
  if (wantsDraft && !group.editable) {
    return jsonError("你在这篇文档上没有编辑权限，只能记录裁决；要修改请让文档所有者处理", 422);
  }

  let draftTask: { id: string; deduped: boolean } | null = null;
  if (wantsDraft) {
    try {
      const task = await createAgentTask({
        ownerId: user.id,
        kind: "custom",
        goal: buildAdjudicationDraftGoal(group, checked.decision, checked.note),
        scope: { docIds: scopeDocIdsForAdjudication(group) },
        source: "wiki",
      });
      draftTask = { id: task.id, deduped: task.deduped };
    } catch (error) {
      logEvent("wiki.adjudication", {
        outcome: "error",
        stage: "draft_task",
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
  await prisma.$transaction(
    group.entries.map((entry) =>
      prisma.wikiAdjudication.upsert({
        where: { ownerId_key: { ownerId: user.id, key: entry.key } },
        create: {
          ownerId: user.id,
          key: entry.key,
          itemKind: entry.kind,
          decision: checked.decision,
          note: checked.note,
          actorId: user.id,
          decidedAt: now,
        },
        update: {
          itemKind: entry.kind,
          decision: checked.decision,
          note: checked.note,
          actorId: user.id,
          decidedAt: now,
        },
      }),
    ),
  );

  // 只记结构：说明（note）与摘录都是用户内容，绝不落日志。
  logEvent("wiki.adjudication", {
    outcome: draftTask ? "draft_dispatched" : "recorded",
    decision: checked.decision,
    hasNote: checked.note.length > 0,
    entries: group.entries.length,
    ...(draftTask ? { taskId: draftTask.id.slice(0, 8) } : {}),
  });

  return Response.json({
    ok: true,
    docId: group.docId,
    decision: checked.decision,
    ...(draftTask ? { draft: true, taskId: draftTask.id, deduped: draftTask.deduped } : {}),
  });
});
