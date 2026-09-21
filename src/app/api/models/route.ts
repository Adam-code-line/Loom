import { NextResponse } from "next/server";
import { ensureExtensions } from "@/lib/extensions/loader";
import { listProviders } from "@/lib/extensions/registry";

/**
 * GET /api/models
 *
 * 返回中央 Registry 中所有 Provider 的元数据（id、kind、displayName、可用模型列表），
 * 供前端 ModelSwitcher 与「模型设置」页使用。
 *
 * 注意：这里只返回模型列表与展示信息，不返回任何 API Key，鉴权信息只在服务端 process.env
 * 中读，不会暴露给客户端。
 */
export const runtime = "nodejs";
// 该路由读的是运行时内存中的注册表，必须实时计算，禁止缓存。
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  // 不能假设 instrumentation 已经灌过 Registry（它的模块实例与本路由不共享内存）。
  // ensureExtensions() 幂等，重复调用没有额外开销。
  ensureExtensions();
  const providers = listProviders();
  // listModels() 的返回值可能是数组，也可能是 Promise<数组>；用 Promise.all 兼容两种形态。
  const payload = await Promise.all(
    providers.map(async (p) => ({
      id: p.id,
      kind: p.kind,
      displayName: p.displayName,
      baseUrl: p.baseUrl,
      // 是否已配好凭据。前端据此提示"未配置 Key"并自动跳过不可用供应商 ——
      // 注意 listModels() 没配 Key 时也会返回默认模型，所以必须单独给这个信号。
      configured: p.isConfigured?.() ?? true,
      models: await Promise.resolve(p.listModels()),
    })),
  );
  return NextResponse.json({ providers: payload });
}