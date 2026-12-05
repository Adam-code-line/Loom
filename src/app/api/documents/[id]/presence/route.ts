import { randomUUID } from "node:crypto";

import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import {
  joinPresence,
  leavePresence,
  presenceSnapshot,
  setPresenceEditing,
  subscribePresence,
  touchPresence,
} from "@/lib/documents/presence";
import { requireUser } from "@/lib/session";

/**
 * /api/documents/[id]/presence —— 在线/编辑中（C3）。
 *
 *   GET   SSE：连上后立刻推一次快照，之后"有人进出/编辑态变化"即时推，
 *         另每 10s 心跳一次（顺便清理 30s 无心跳的掉线连接）。
 *   POST  { editing: boolean }：输入活动时声明正在编辑，停手/离开时撤销。
 *
 * 权限：与读评论一致（view 档）。在线表只是展示，**不能**被当成权限判断
 * 依据（C3 的硬规矩）——每次连上仍然重新过可见性谓词。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

async function assertVisible(id: string, userId: string): Promise<boolean> {
  const vis = await loadVisibility(userId);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis) },
    select: { id: true },
  });
  return Boolean(doc);
}

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  if (!(await assertVisible(id, user.id))) return jsonError(`文档不存在：${id}`, 404);

  const connectionId = randomUUID();
  joinPresence(id, {
    connectionId,
    userId: user.id,
    name: user.name || user.email || "协作者",
  });

  const encoder = new TextEncoder();
  let cleanup = () => {};

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let unsubscribe = () => {};

      const send = () => {
        if (closed) return;
        const payload = JSON.stringify({
          members: presenceSnapshot(id),
          selfId: user.id,
        });
        try {
          controller.enqueue(encoder.encode(`event: presence\ndata: ${payload}\n\n`));
        } catch {
          cleanup();
        }
      };

      send();
      unsubscribe = subscribePresence(id, send);
      const timer = setInterval(() => {
        touchPresence(id, connectionId);
        send();
      }, 10_000);

      cleanup = () => {
        if (closed) return;
        closed = true;
        clearInterval(timer);
        unsubscribe();
        leavePresence(id, connectionId);
        try {
          controller.close();
        } catch {
          // 客户端已断开，close 会抛；没有可补救的。
        }
      };
      req.signal.addEventListener("abort", cleanup);
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      // 反代/压缩中间件别缓冲事件流，否则"实时"会变成"攒一波"。
      "X-Accel-Buffering": "no",
    },
  });
});

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  if (!(await assertVisible(id, user.id))) return jsonError(`文档不存在：${id}`, 404);

  const body = (await readJson(req)) as { editing?: unknown } | null;
  if (!body || typeof body.editing !== "boolean") {
    return jsonError("editing 必须是布尔值", 400);
  }
  setPresenceEditing(id, user.id, body.editing);
  return Response.json({ ok: true });
});
