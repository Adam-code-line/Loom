/**
 * 通知中心与知识回流的「已见游标」：存在 UserPref（scope=notifications）里。
 *
 *   - `tasksSeenAt`：上次打开铃铛的时间点（过滤「自上次以来新结束」的任务完成项）；
 *   - `wikiSeenAt` ：上次打开知识库「全部」的时间点（「自你上次来」摘要带与
 *     铃铛 knowledge 聚合项共用同一游标，F1 拍板 #2）。
 *
 * 两个写入者必须**合并写**（先读旧 JSON 再覆盖自己的字段）——否则后写者会把
 * 另一个游标抹掉。单人自托管无并发问题，read-modify-write 足够；读写失败只打
 * 日志不抛错，绝不阻塞铃铛 / 知识库主链路。
 */

import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

export const NOTIFICATIONS_SCOPE = "notifications";

interface NotificationsPref {
  tasksSeenAt?: number;
  wikiSeenAt?: number;
}

function failReason(e: unknown): string {
  return e instanceof Error ? e.message.slice(0, 200) : String(e);
}

function parsePref(json: string): NotificationsPref {
  try {
    const parsed: unknown = JSON.parse(json);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as NotificationsPref)
      : {};
  } catch {
    return {};
  }
}

function validTimestamp(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

async function readPref(userId: string): Promise<NotificationsPref | null> {
  const row = await prisma.userPref.findUnique({
    where: { userId_scope: { userId, scope: NOTIFICATIONS_SCOPE } },
    select: { json: true },
  });
  return row ? parsePref(row.json) : {};
}

async function writePref(
  userId: string,
  pref: NotificationsPref,
  event: "notifications.cursor_write_failed" | "wiki.cursor_write_failed",
): Promise<void> {
  try {
    const payload = JSON.stringify(pref);
    await prisma.userPref.upsert({
      where: { userId_scope: { userId, scope: NOTIFICATIONS_SCOPE } },
      update: { json: payload, version: { increment: 1 } },
      create: { userId, scope: NOTIFICATIONS_SCOPE, json: payload },
    });
  } catch (e) {
    logEvent(event, { reason: failReason(e) });
  }
}

export interface NotificationCursors {
  tasksSeenAt: number | null;
  wikiSeenAt: number | null;
}

/** 一次读取两个游标（铃铛 feed 同时需要任务完成与知识回流游标）。 */
export async function getNotificationCursors(userId: string): Promise<NotificationCursors> {
  try {
    const pref = await readPref(userId);
    return {
      tasksSeenAt: validTimestamp(pref?.tasksSeenAt),
      wikiSeenAt: validTimestamp(pref?.wikiSeenAt),
    };
  } catch (e) {
    logEvent("notifications.cursor_read_failed", { reason: failReason(e) });
    return { tasksSeenAt: null, wikiSeenAt: null };
  }
}

export async function setNotificationsCursor(
  userId: string,
  tasksSeenAt: number,
): Promise<void> {
  try {
    const pref = (await readPref(userId)) ?? {};
    await writePref(userId, { ...pref, tasksSeenAt }, "notifications.cursor_write_failed");
  } catch (e) {
    logEvent("notifications.cursor_write_failed", { reason: failReason(e) });
  }
}

/** 知识回流游标（上次打开知识库「全部」的时间点）；从未打开过返回 null。 */
export async function getWikiSeenAt(userId: string): Promise<number | null> {
  try {
    const pref = await readPref(userId);
    return validTimestamp(pref?.wikiSeenAt);
  } catch (e) {
    logEvent("wiki.cursor_read_failed", { reason: failReason(e) });
    return null;
  }
}

/** 推进知识回流游标（单调不减：时钟回拨也不会把已读游标拨回去）。 */
export async function setWikiSeenAt(userId: string, seenAt: number): Promise<void> {
  try {
    const pref = (await readPref(userId)) ?? {};
    const prev = validTimestamp(pref.wikiSeenAt) ?? 0;
    const next = Math.max(prev, Math.floor(seenAt));
    await writePref(userId, { ...pref, wikiSeenAt: next }, "wiki.cursor_write_failed");
  } catch (e) {
    logEvent("wiki.cursor_write_failed", { reason: failReason(e) });
  }
}
