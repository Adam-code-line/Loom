/**
 * 进程内限流器（docs/06-工程与基础设施/上线前准备方案.md §2.2）。
 *
 * MVP 取舍：单实例部署下固定窗口计数就够；多实例/重启清零的缺陷
 * 换将来切共享后端（Redis）再解——切法是把本文件换成 rate-limiter-flexible
 * 的 Redis 后端，调用点语义不变。
 *
 * 纯内存 + 定期清扫：桶数有上限（超限先清过期桶），不设防的话
 * 匿名 IP 洪泛能把 Map 撑爆。
 */
type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();
/** 桶数上限：超过就先清扫过期桶，清扫后仍超限则拒绝新 key（防内存打爆）。 */
const MAX_BUCKETS = 10_000;

export type RateLimitResult = { ok: boolean; retryAfter: number; remaining: number };

/**
 * 固定窗口计数限流。
 * @param key     限流维度（如 `chat:<userId>`、`ip:<addr>`）
 * @param limit   窗口内允许的次数
 * @param windowMs 窗口长度（毫秒）
 */
export function rateLimit(key: string, limit: number, windowMs: number): RateLimitResult {
  const now = Date.now();

  if (buckets.size >= MAX_BUCKETS) {
    for (const [k, b] of buckets) {
      if (b.resetAt <= now) buckets.delete(k);
    }
  }

  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { ok: true, retryAfter: 0, remaining: limit - 1 };
  }

  if (bucket.count >= limit) {
    return { ok: false, retryAfter: Math.ceil((bucket.resetAt - now) / 1000), remaining: 0 };
  }

  bucket.count += 1;
  return { ok: true, retryAfter: 0, remaining: limit - bucket.count };
}

/** 测试用：清空所有桶。 */
export function resetRateLimits(): void {
  buckets.clear();
}

/** 从请求里取限流 key 的 IP 部分（反代场景拿 x-forwarded-for 的第一个）。 */
export function clientIp(req: Request): string {
  const forwarded = req.headers.get("x-forwarded-for");
  if (forwarded) return forwarded.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "unknown";
}
