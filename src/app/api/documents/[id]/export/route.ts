import { prisma } from "@/lib/db";
import { jsonError, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { requireUser } from "@/lib/session";

/**
 * GET /api/documents/[id]/export?format=md
 *
 * 导出 markdown：**原样下发 `content`**，不做任何二次序列化。
 * 这是"content 是事实来源"最直接的验证——导出结果必须与正文逐字相等，
 * 一旦这里开始拼装，就说明正文里混进了别的东西。
 *
 * 不做 html / docx：打印（浏览器 Ctrl+P）已经覆盖了"给别人看"的需求，
 * 服务端生成 PDF/Word 要引一套渲染链，收益不成比例（方案 §5.4）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

/** 文件名里不能出现路径分隔符与 Windows 保留字符。 */
function safeName(title: string): string {
  const cleaned = title.replace(/[\\/:*?"<>|\r\n]+/g, " ").replace(/\s+/g, " ").trim();
  return (cleaned || "document").slice(0, 80);
}

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const format = new URL(req.url).searchParams.get("format") ?? "md";
  if (format !== "md") return jsonError("目前只支持 format=md", 400);

  // 导出 = 拿走全文：view 及以上（团队协作 §4.3；能读就能导出，权限不分家）。
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
    select: { title: true, content: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const filename = `${safeName(doc.title)}.md`;

  return new Response(doc.content, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      // 中文文件名用 RFC 5987 的 filename*，老的 ASCII 兜底给一个纯英文名。
      "Content-Disposition": `attachment; filename="document.md"; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Cache-Control": "no-store",
    },
  });
});
