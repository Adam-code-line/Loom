import { route } from "@/lib/api";
import {
  listExtensionMetadata,
  registryCounts,
} from "@/lib/extensions/metadata";

/**
 * GET /api/extensions
 *
 * 返回扩展元数据（数据库中的可编辑信息）与 Registry 实时数量。
 * 两者的差异本身就是有用的信号：如果数量与元数据条数对不上，
 * 说明有扩展刚被加载进来还没同步，或某个扩展被移除了。
 * 具体同步与读取逻辑见 lib/extensions/metadata.ts。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = route(async (): Promise<Response> => {
  const extensions = await listExtensionMetadata();
  return Response.json({ extensions, counts: registryCounts() });
});
