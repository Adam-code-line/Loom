import { NextRequest } from "next/server";
import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider } from "@/lib/extensions/registry";
import type { ChatMessage } from "@/lib/extensions/types";

/**
 * POST /api/chat
 *
 * 入参（JSON Body）：
 *   - providerId  必填，对应 Registry 中的 Provider.id，例如 "openai" / "deepseek"
 *   - model       必填，对应 Provider.listModels() 中的某个 id
 *   - messages    必填，ChatMessage[]，按对话顺序，包含 system / user / assistant
 *   - temperature 可选
 *   - maxTokens   可选
 *
 * 出参：NDJSON 流（每个 chunk 一行 JSON），方便前端用 ReadableStream 流式解析。
 *   - 正常帧：{ delta: string, done?: bool, usage?: { inputTokens, outputTokens } }
 *   - 错误帧：{ error: string }
 *
 * 路由用 nodejs runtime：edge runtime 也能跑 fetch，但本项目当前不会部署到 edge；
 * 选 nodejs 后未来要接 Prisma 持久化时不需要再迁移 runtime。
 */
export const runtime = "nodejs";
// 该路由依赖请求体，因此必须强制动态，禁用 Next 的构建期静态化。
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest): Promise<Response> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  // 入参校验：所有字段缺失时给出明确报错，便于前端排错。
  const params = body as Partial<{
    providerId: string;
    model: string;
    messages: ChatMessage[];
    temperature: number;
    maxTokens: number;
  }>;
  if (!params.providerId || !params.model || !Array.isArray(params.messages)) {
    return Response.json(
      { error: "缺少必要字段：providerId / model / messages" },
      { status: 400 },
    );
  }

  // 与 /api/models 同理：Registry 必须在本进程内确定就绪，否则会误报"未注册的 Provider"。
  ensureExtensions();
  const provider = getProvider(params.providerId);
  if (!provider) {
    return Response.json(
      { error: `未注册的 Provider："${params.providerId}"` },
      { status: 404 },
    );
  }

  try {
    const upstream = await provider.streamChat({
      model: params.model,
      messages: params.messages,
      temperature: params.temperature,
      maxTokens: params.maxTokens,
    });

    // 把 ProviderSpec 的 AsyncIterable<StreamChunk> 转成前端友好的 NDJSON 字节流：
    // 每帧一行 JSON，字段名稳定（delta/done/usage/error），便于客户端按行 split。
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      async start(controller) {
        try {
          for await (const chunk of upstream) {
            controller.enqueue(encoder.encode(JSON.stringify(chunk) + "\n"));
          }
          controller.close();
        } catch (e) {
          // 单帧错误不会让前端拿不到已经吐出的内容；只把错误作为尾帧。
          const message = e instanceof Error ? e.message : String(e);
          controller.enqueue(
            encoder.encode(JSON.stringify({ error: message }) + "\n"),
          );
          controller.close();
        }
      },
    });

    return new Response(stream, {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        // 关闭 nginx 这类反代的缓冲，让首字节尽快到达浏览器。
        "Cache-Control": "no-cache, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  } catch (e) {
    // 启动阶段就失败（鉴权错误、参数错误等）走常规 JSON 错误。
    const message = e instanceof Error ? e.message : String(e);
    return Response.json({ error: message }, { status: 500 });
  }
}