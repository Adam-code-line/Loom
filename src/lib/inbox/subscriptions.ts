import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";
import { safeFetchBytes } from "@/lib/wiki/safe-fetch";

import { ingestInboxContent } from "./ingest";
import { parseFeed } from "./rss";

/**
 * 订阅源增量同步（批 6 A6，对标 WeKnora 的数据源自动同步）。
 *
 * 只做 RSS / Atom 一种，先把「订阅 → 新条目 → Inbox 草稿」跑通：
 *   - **只写 Inbox 草稿**：复用 `ingestInboxContent`（转正 / 编辑仍由人做）；
 *   - **去重不另建表**：条目用 `sourceUrl` 走同一套 `externalId` 幂等键，
 *     与剪藏 / 手动投递天然合并；
 *   - **SSRF 复用 `safeFetch`**：每跳私网拒绝、超时、响应体上限都在那一层；
 *   - **失败可见**：连续失败计数 + `lastError` + `inbox.subscription` 事件，
 *     达到上限后暂停自动同步，用户可在设置页手动重试。
 *
 * 调度挂在 agent worker 的低频旁路（见 worker.ts），与任务抢占互不影响。
 */

/** 单次抓取响应体上限（feed 一般几百 KB；2MB 足够容错）。 */
export const FEED_MAX_BYTES = 2 * 1024 * 1024;
/** 同一订阅两次自动同步的最小间隔。 */
export const SUBSCRIPTION_MIN_INTERVAL_MS = 15 * 60_000;
/** 连续失败达到这个次数就暂停自动同步（等用户手动重试）。 */
export const SUBSCRIPTION_MAX_FAILURES = 5;
/** 单轮最多处理几个订阅（避免一次 tick 打爆上游站点）。 */
export const SUBSCRIPTION_TICK_LIMIT = 20;

export interface SubscriptionSyncResult {
  created: number;
  duplicates: number;
  skipped: number;
  error?: string;
}

interface SubscriptionRow {
  id: string;
  ownerId: string;
  url: string;
  title: string;
}

function failureOf(code: string): SubscriptionSyncResult {
  return { created: 0, duplicates: 0, skipped: 0, error: code };
}

/** 失败只累加计数 + 记原因，不推进 `lastFetchedAt`（增量游标只在成功时前进）。 */
async function markFailure(subscriptionId: string, reason: string): Promise<void> {
  await prisma.inboxSubscription.update({
    where: { id: subscriptionId },
    data: { lastError: reason.slice(0, 200), failureCount: { increment: 1 } },
  });
}

/**
 * 同步一个订阅：抓取 → 解析 → 逐条入库（幂等）。
 *
 * 返回计数用于事件与设置页展示；单条入库失败只跳过该条，不让整轮失败。
 */
export async function syncSubscription(
  subscription: SubscriptionRow,
): Promise<SubscriptionSyncResult> {
  const fetched = await safeFetchBytes(subscription.url, {
    maxBytes: FEED_MAX_BYTES,
    timeoutMs: 15_000,
    headers: {
      accept:
        "application/rss+xml, application/atom+xml, application/xml;q=0.9, text/xml;q=0.8, */*;q=0.5",
      "user-agent": "LoomFeedBot/1.0",
    },
  });
  if (!fetched.ok) {
    await markFailure(subscription.id, `fetch_${fetched.failure.error}`);
    return failureOf(`fetch_${fetched.failure.error}`);
  }

  // feed 声明非 UTF-8（如 GBK）时这里会乱码：只做 UTF-8 是当前已知限制，
  // 抓到乱码不会静默——解析失败会进 lastError，用户能看到"这个源读不了"。
  const xml = new TextDecoder("utf-8").decode(fetched.bytes);
  const parsed = parseFeed(xml, { baseUrl: fetched.finalUrl });
  if (!parsed.ok) {
    await markFailure(subscription.id, `feed_${parsed.reason}`);
    return failureOf(`feed_${parsed.reason}`);
  }

  let created = 0;
  let duplicates = 0;
  let skipped = 0;
  for (const item of parsed.feed.items) {
    if (!item.summary?.trim() || !item.link) {
      skipped += 1;
      continue;
    }
    try {
      const result = await ingestInboxContent(subscription.ownerId, {
        content: item.summary,
        title: item.title || undefined,
        sourceUrl: item.link,
        sourceType: "rss",
        channel: "rss",
        ...(item.publishedAt ? { fetchedAt: item.publishedAt } : {}),
      });
      if (result.duplicated) duplicates += 1;
      else created += 1;
    } catch (e) {
      skipped += 1;
      logEvent("inbox.subscription", {
        outcome: "item_error",
        subscription: subscription.id.slice(0, 8),
        reason: (e as Error).message.slice(0, 120),
      });
    }
  }

  await prisma.inboxSubscription.update({
    where: { id: subscription.id },
    data: {
      lastFetchedAt: new Date(),
      lastError: null,
      failureCount: 0,
      // feed 自带标题且用户还没设过时补上（首次订阅的展示名）。
      ...(subscription.title ? {} : parsed.feed.title ? { title: parsed.feed.title } : {}),
    },
  });
  logEvent("inbox.subscription", {
    outcome: "synced",
    subscription: subscription.id.slice(0, 8),
    items: parsed.feed.items.length,
    created,
    duplicates,
    skipped,
  });
  return { created, duplicates, skipped };
}

/**
 * 跑一轮同步：挑到期且未被暂停的订阅，逐个同步。
 *
 * 顺序按 `lastFetchedAt` 最早的先跑（NULL 优先），单轮上限固定，
 * 下个 tick 继续——不追求"一轮追平全部订阅"。
 */
export async function runSubscriptionTick(
  now: number = Date.now(),
): Promise<{ subscriptions: number; created: number; duplicates: number; failed: number }> {
  const due = await prisma.inboxSubscription.findMany({
    where: {
      enabled: true,
      failureCount: { lt: SUBSCRIPTION_MAX_FAILURES },
      OR: [
        { lastFetchedAt: null },
        { lastFetchedAt: { lt: new Date(now - SUBSCRIPTION_MIN_INTERVAL_MS) } },
      ],
    },
    orderBy: { lastFetchedAt: { sort: "asc", nulls: "first" } },
    take: SUBSCRIPTION_TICK_LIMIT,
    select: { id: true, ownerId: true, url: true, title: true },
  });
  if (due.length === 0) return { subscriptions: 0, created: 0, duplicates: 0, failed: 0 };

  let created = 0;
  let duplicates = 0;
  let failed = 0;
  for (const subscription of due) {
    try {
      const result = await syncSubscription(subscription);
      if (result.error) {
        failed += 1;
        logEvent("inbox.subscription", {
          outcome: "error",
          subscription: subscription.id.slice(0, 8),
          reason: result.error,
        });
      } else {
        created += result.created;
        duplicates += result.duplicates;
      }
    } catch (e) {
      failed += 1;
      logEvent(
        "inbox.subscription",
        {
          outcome: "error",
          subscription: subscription.id.slice(0, 8),
          reason: (e as Error).message.slice(0, 120),
        },
        "warn",
      );
    }
  }
  return { subscriptions: due.length, created, duplicates, failed };
}
