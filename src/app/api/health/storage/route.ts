import { statfs } from "node:fs/promises";

import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";
import { uploadRoot } from "@/lib/documents/attachments";
import { sessionUser } from "@/lib/session";

/**
 * GET /api/health/storage
 *
 * 附件容量观测（图片存储与加载策略方案 §P2）。`/api/health` 是公开端点、
 * 契约上"不返回用户数据"，所以容量数字单独放这里，**要求登录态**。
 *
 * 返回：附件行数、总字节、磁盘剩余（statfs 不可用时为 null）。
 * 阈值观测走写路径的 `storage.warn` 事件与 `pnpm db:audit-attachments`；
 * 这里只给人工排查用，不做告警。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  const user = await sessionUser();
  if (!user) {
    return NextResponse.json({ error: "未登录" }, { status: 401 });
  }

  const [aggregate, diskFreeBytes] = await Promise.all([
    prisma.documentAttachment.aggregate({ _count: { _all: true }, _sum: { size: true } }),
    statfs(uploadRoot())
      .then((info) => Number(info.bavail) * Number(info.bsize))
      .catch(() => null),
  ]);

  return NextResponse.json(
    {
      attachments: aggregate._count._all,
      bytes: aggregate._sum.size ?? 0,
      diskFreeBytes,
      ts: new Date().toISOString(),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
