import { jsonError, readJson, route } from "@/lib/api";
import { requireUser } from "@/lib/session";
import {
  IMPORT_FILE_MAX,
  IMPORT_MAX_FILES,
  importMarkdownFiles,
} from "@/lib/wiki/import-md";
import { emitMembershipSignal } from "@/lib/wiki/membership-signal";

/**
 * POST /api/wiki/import —— Markdown 批量导入（智库可感知方案 阶段四 G）。
 *
 * 客户端把文件读成文本后分批 POST（每批一个请求，进度条 = 已入库/总数，
 * **真实进度**不是装的）；服务端每批走与「存为文档」形态④相同的落库管线
 * （建稿 → 版本快照 → 语义调度），导入即转正（inbox=false）。
 *
 * 双闸：客户端选择时已经按 IMPORT_MAX_FILES / IMPORT_FILE_MAX 筛过一遍，
 * 服务端 importMarkdownFiles 内的 selectImportable 再筛一遍——两边规则
 * 同源（同一个纯函数），不会漂移。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as { files?: unknown } | null;

  if (!body || !Array.isArray(body.files)) {
    return jsonError("缺少 files 数组");
  }
  if (body.files.length > IMPORT_MAX_FILES) {
    return jsonError(`单次最多导入 ${IMPORT_MAX_FILES} 个文件，请分两次`, 413);
  }
  for (const file of body.files) {
    const f = file as { name?: unknown; content?: unknown };
    if (typeof f.name !== "string" || typeof f.content !== "string") {
      return jsonError("每个文件需要 { name, content } 字段", 422);
    }
    if (f.content.length > IMPORT_FILE_MAX) {
      return jsonError(`文件过大：${f.name.slice(0, 60)}`, 413);
    }
  }

  const { result, failed } = await importMarkdownFiles(
    body.files as Array<{ name: string; content: string }>,
    { ownerId: user.id },
  );
  // L0 归属（B5）：导入即转正，逐篇判定（只记日志；主题页草案由 B6 批量编译处理）。
  for (const docId of result.docIds) emitMembershipSignal(user.id, docId, "import");
  return Response.json(result, { status: failed.length > 0 && result.imported === 0 ? 500 : 201 });
});
