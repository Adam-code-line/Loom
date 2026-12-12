/**
 * 通知中心的「已见游标」：记录用户上次打开铃铛的时间点，用来过滤出
 * "自上次以来新结束"的任务完成项。
 *
 * 存在 UserPref（scope=notifications）里——单人自托管无并发问题，last-write-writes
 * 可接受；不新建表、不做迁移。读写失败只打日志不抛错，绝不阻塞铃铛主链路。
 */

import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

export const NOTIFICATIONS_SCOPE = "notifications";

interface NotificationsPref {
  tasksSeenAt?: number;
}

function failReason(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 200) : String(e);
}

export async function getNotificationsCursor(userId: string): Promise<number | null> {
  try {
    const row = await prisma.userPref.findUnique({
      where: { userId_scope: { userId, scope: NOTIFICATIONS_SCOPE } },
      select: { json: true },
    });
    if (!row) return null;
    const v = JSON.parse(row.json) as NotificationsPref;
    return typeof v.tasksSeenAt === "number" && Number.isFinite(v.tasksSeenAt)
      ? v.tasksSeenAt
      : null;
  } catch (e) {
    logEvent("notifications.cursor_read_failed", { reason: failReason(e) });
    return null;
  }
}

export async function setNotificationsCursor(
  userId: string,
  tasksSeenAt: number,
): Promise<void> {
  try {
    const payload = JSON.stringify({ tasksSeenAt });
    await prisma.userPref.upsert({
      where: { userId_scope: { userId, scope: NOTIFICATIONS_SCOPE } },
      update: { json: payload, version: { increment: 1 } },
      create: { userId, scope: NOTIFICATIONS_SCOPE, json: payload },
    });
  } catch (e) {
    logEvent("notifications.cursor_write_failed", { reason: failReason(e) });
  }
}
