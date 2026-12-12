import { route } from "@/lib/api";
import { loadVisibility } from "@/lib/documents/access";
import { loadSharedDocs } from "@/lib/documents/list";
import { requireUser } from "@/lib/session";

/**
 * GET /api/shares —— 「与我共享」（团队协作方案 §七）。
 *
 * 谓词反查：授给我本人或我所在的某个团队、且**不是我自己的**文档
 * （自己的文档本来就在 /docs 主列表里，不重复出现）。
 * 接收者侧不落库任何东西（§3.2）——这个列表每次都是谓词现算的。
 *
 * 「已转正」与取数口径统一走 `lib/documents/list.ts`，与 /docs/all 的
 * 「与我共享」区块共用同一份实现（AGENTS §7.2-15）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const vis = await loadVisibility(user.id);
  return Response.json({ documents: await loadSharedDocs(vis, 100) });
});
