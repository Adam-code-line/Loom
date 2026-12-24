import { readJson, route } from "@/lib/api";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";
import { requireUser } from "@/lib/session";

import { syncSubscription } from "@/lib/inbox/subscriptions";

/**
 * /api/inbox/subscriptions —— 订阅源管理（批 6 A6）。
 *
 *   GET    列出本人订阅（含失败原因与最近同步时间）
 *   POST   { url } 新增并立即同步一次（首屏就有草稿，不用等 worker）
 *   PATCH  { id, enabled? , retry? } 启停 / 手动重试（重试会清零失败计数）
 *   DELETE ?id= 取消订阅（已入库的草稿不受影响）
 *
 * 只写 Inbox 草稿由 ingest 内核保证；这里只做归属校验与 URL 形状校验，
 * SSRF 防护在 `safeFetch`（每跳私网拒绝）。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const URL_MAX_CHARS = 2048;

/** 只接受 http(s) 且能解析的地址；坏值在入口就拒绝，不留给 worker。 */
function normalizeFeedUrl(raw: string): string | null {
  const text = raw.trim();
  if (!text || text.length > URL_MAX_CHARS) return null;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return null;
    return url.toString();
  } catch {
    return null;
  }
}

export const GET = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const rows = await prisma.inboxSubscription.findMany({
    where: { ownerId: user.id },
    orderBy: { createdAt: "asc" },
    select: {
      id: true,
      url: true,
      title: true,
      enabled: true,
      lastFetchedAt: true,
      lastError: true,
      failureCount: true,
    },
  });
  return Response.json({ subscriptions: rows }, { headers: { "Cache-Control": "no-store" } });
});

export const POST = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{ url: string }> | null;
  const url = normalizeFeedUrl(typeof body?.url === "string" ? body.url : "");
  if (!url) {
    return Response.json({ error: "需要一个 http(s) 的订阅地址（RSS / Atom）" }, { status: 422 });
  }

  const existing = await prisma.inboxSubscription.findFirst({
    where: { ownerId: user.id, url },
    select: { id: true },
  });
  if (existing) {
    return Response.json({ error: "这个地址已经订阅过了", id: existing.id }, { status: 409 });
  }

  const created = await prisma.inboxSubscription.create({
    data: { ownerId: user.id, url },
    select: { id: true, ownerId: true, url: true, title: true },
  });
  logEvent("inbox.subscription", { outcome: "added", subscription: created.id.slice(0, 8) });

  // 立即同步一次：首次订阅能马上看到草稿；失败也保留订阅（lastError 可见）。
  const result = await syncSubscription(created);
  return Response.json({
    subscription: { id: created.id, url: created.url, title: created.title },
    result,
  });
});

export const PATCH = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const body = (await readJson(req)) as Partial<{
    id: string;
    enabled: boolean;
    retry: boolean;
  }> | null;
  const id = typeof body?.id === "string" ? body.id.trim() : "";
  if (!id) return Response.json({ error: "缺少订阅 id" }, { status: 422 });

  const row = await prisma.inboxSubscription.findFirst({
    where: { id, ownerId: user.id },
    select: { id: true },
  });
  if (!row) return Response.json({ error: "订阅不存在" }, { status: 404 });

  const data: {
    enabled?: boolean;
    failureCount?: number;
    lastError?: null;
    lastFetchedAt?: null;
  } = {};
  if (typeof body?.enabled === "boolean") data.enabled = body.enabled;
  // 手动重试：清零失败计数并把游标推回"从未同步"，下个 tick 立即到期。
  if (body?.retry === true) {
    data.failureCount = 0;
    data.lastError = null;
    data.lastFetchedAt = null;
    data.enabled = true;
  }
  if (Object.keys(data).length === 0) {
    return Response.json({ error: "没有要更新的字段" }, { status: 422 });
  }
  const updated = await prisma.inboxSubscription.update({
    where: { id },
    data,
    select: { id: true, enabled: true, failureCount: true, lastFetchedAt: true },
  });
  return Response.json({ subscription: updated });
});

export const DELETE = route(async (req: Request): Promise<Response> => {
  const user = await requireUser(req);
  const id = (new URL(req.url).searchParams.get("id") ?? "").trim();
  if (!id) return Response.json({ error: "缺少订阅 id" }, { status: 422 });
  const deleted = await prisma.inboxSubscription.deleteMany({ where: { id, ownerId: user.id } });
  if (deleted.count === 0) return Response.json({ error: "订阅不存在" }, { status: 404 });
  logEvent("inbox.subscription", { outcome: "removed", subscription: id.slice(0, 8) });
  return Response.json({ ok: true });
});
