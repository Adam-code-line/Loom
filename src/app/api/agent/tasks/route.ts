import { readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import { createAgentTask } from "@/lib/agent/queue";
import { loadTaskBoardCards } from "@/lib/agent/work-overview";
import {
  DEFAULT_GOALS,
  IMPLEMENTED_KINDS,
  KIND_LABELS,
  isImplementedKind,
  isTaskKind,
  isTaskSource,
  parseTaskScope,
} from "@/lib/agent/types";
import { findUserTaskTemplate } from "@/lib/agent/user-tasks";

/**
 * /api/agent/tasks
 *
 *   GET  任务台卡片读模型（活跃 + 最近历史、步骤进度、提案计数），供对话右栏同步。
 *   POST 建一条任务（任务台模板卡 / 自定义目标共用）。
 *
 * A1 只开放已实现的 kind；未实现的其它类型在入口就 422，不建"注定失败"的任务。
 * 预算不从这里暴露——默认值即方案口径（§9-4），调参是后续任务台的高级项。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const board = await loadTaskBoardCards(user.id);
  return Response.json({ board }, { headers: { "Cache-Control": "no-store" } });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{
    kind: string;
    goal: string;
    scope: Record<string, unknown>;
    source: string;
    /** 自定义任务模板 id（批 5 A8）：模板的目标 / 作用域 / 预算由服务端决定。 */
    templateId: string;
  }> | null;

  // 来源只用于度量，不参与权限或执行逻辑：白名单外一律 unknown，
  // 不让客户端伪造一个统计口径。
  const source = isTaskSource(body?.source) ? body.source : "unknown";

  // === 自定义任务模板（A8）：确定性派发。 ===
  // 模板已经把「目标 / 作用域 / 预算上限」定死，不需要模型再解释一遍，因此这里
  // 直接建任务（对话派发仍保留给自由目标）；模板派生的任务永远是 custom。
  const templateId = typeof body?.templateId === "string" ? body.templateId.trim() : "";
  if (templateId) {
    const template = findUserTaskTemplate(templateId);
    if (!template) {
      return Response.json({ error: `自定义任务模板不存在：${templateId}` }, { status: 422 });
    }
    try {
      const task = await createAgentTask({
        ownerId: user.id,
        kind: "custom",
        goal: (typeof body?.goal === "string" ? body.goal.trim() : "") || template.goal,
        scope: template.scope,
        budget: template.budget,
        source,
      });
      return Response.json({
        task: {
          id: task.id,
          kind: task.kind,
          status: task.status,
          goal: task.goal,
          createdAt: task.createdAt,
        },
        templateId: template.id,
        deduped: task.deduped,
      });
    } catch (e) {
      return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 422 });
    }
  }

  const kind = body?.kind;
  if (!isTaskKind(kind)) {
    return Response.json({ error: `未知任务类型：${String(kind)}` }, { status: 422 });
  }
  if (!isImplementedKind(kind)) {
    return Response.json(
      {
        error: `该任务类型尚未实现（当前开放：${IMPLEMENTED_KINDS.map(
          (implemented) => KIND_LABELS[implemented],
        ).join("、")}）`,
      },
      { status: 422 },
    );
  }

  const goal = (typeof body?.goal === "string" ? body.goal.trim() : "") || DEFAULT_GOALS[kind];
  if (!goal) {
    return Response.json({ error: "请填写任务目标" }, { status: 422 });
  }

  const scope =
    body?.scope && typeof body.scope === "object"
      ? parseTaskScope(JSON.stringify(body.scope))
      : undefined;

  try {
    const task = await createAgentTask({ ownerId: user.id, kind, goal, scope, source });
    return Response.json({
      task: {
        id: task.id,
        kind: task.kind,
        status: task.status,
        goal: task.goal,
        createdAt: task.createdAt,
      },
      // 命中在飞任务时没有新建（daily_brief / lint_audit）——前端据此保持
      // 「正在生成」态，不把它当成一次新的下发。
      deduped: task.deduped,
    });
  } catch (e) {
    // createAgentTask 的抛错只有一种来源：入参 / 模型可用性校验（方案 §5.2）。
    return Response.json({ error: e instanceof Error ? e.message : String(e) }, { status: 422 });
  }
});
