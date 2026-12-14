import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import {
  generateIndexIntro,
  type IndexIntroOutcome,
} from "@/lib/wiki/index-intro";

/**
 * POST /api/wiki/index/intro —— 分区简介卡的「生成简介 / 重新生成」入口。
 *
 * body：`{ docId }`（分区根索引的文档 id）。
 * 与创建后的自动生成共用 `generateIndexIntro`：同一套冻结判据与落库口径，
 * 按钮只是把同一件事改成用户手动触发。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { docId?: unknown } | null;
  const docId = typeof body?.docId === "string" ? body.docId.trim() : "";
  if (!docId) return jsonError("缺少索引文档 id");

  const result = await generateIndexIntro(user.id, docId);
  if (result.outcome === "generated") {
    return Response.json(result);
  }
  return jsonError(FAILURE_MESSAGE[result.outcome], FAILURE_STATUS[result.outcome]);
});

const FAILURE_STATUS: Record<Exclude<IndexIntroOutcome, "generated">, number> = {
  frozen: 409,
  empty: 422,
  not_index: 404,
  no_model: 503,
  invalid_output: 502,
  error: 500,
};

const FAILURE_MESSAGE: Record<Exclude<IndexIntroOutcome, "generated">, string> = {
  frozen: "索引页已被人工编辑，自动生成已停用；请直接编辑索引页正文",
  empty: "这个分区还没有主题，暂时没有可概括的内容",
  not_index: "索引不存在或不属于当前用户",
  no_model: "还没有可用的模型，请先在设置里配置供应商",
  invalid_output: "模型输出不可用，请重试",
  error: "生成失败，请稍后重试",
};
