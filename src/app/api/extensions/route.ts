import { ensureExtensions } from "@/lib/extensions/loader";
import {
  listCapabilities,
  listPacks,
  listTools,
  registryStats,
} from "@/lib/extensions/registry";
import { registerWikiTool } from "@/lib/wiki/wiki-tool";
import { registerAgentTool } from "@/lib/agent/chat-tool";

/**
 * GET /api/extensions
 *
 * 返回当前装了哪些扩展包、宿主提供了哪些能力、以及每个包是否真的生效。
 *
 * 为什么要这个接口：扩展机制最常见的故障不是报错，而是**"装了但没生效"**——
 * 块没出现、工具没出现，界面上看不出任何区别，只能靠猜。这个接口把答案直接给出来：
 * 哪个包被禁用了、哪个缺能力、缺的是哪一个。
 *
 * 能力（capabilities）是宿主侧的环境事实，与注册表里的扩展无关，因此和包状态一起返回，
 * 前端才能把"缺 vision"翻译成人话。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  ensureExtensions();
  // wiki_upsert（智库 P1）：服务端写库工具，注册点与 /api/chat 同一守卫，幂等。
  registerWikiTool();
  // dispatch_task（B1）：对话 → 任务层，注册点与 /api/chat 同一守卫，幂等。
  registerAgentTool();

  return Response.json({
    capabilities: listCapabilities(),
    stats: registryStats(),
    packs: listPacks(),
    tools: listTools().map((t) => ({
      name: t.name,
      description: t.description,
    })),
  });
}
