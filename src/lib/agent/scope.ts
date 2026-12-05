import type { Prisma } from "@prisma/client";

import type { TaskScope } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * 把任务作用域翻译成 Prisma where 片段（所有 precompute 共用，B0）。
 *
 * 作用域只负责**收窄**：空 scope 返回空数组，默认范围由各 kind 自己决定；
 * tag / folderId / docIds / sinceDays 一律在这里生效，不再散落在分支里
 * （优化建议 §3.2：作用域不准会让预算与"别碰真实文档"的安全假设一起松动）。
 *
 * 纯函数（只构造对象、不查库），verify 可直测。
 */
export function scopeFilters(
  scope: TaskScope,
  now: number = Date.now(),
): Prisma.DocumentWhereInput[] {
  const filters: Prisma.DocumentWhereInput[] = [];

  if (scope.folderId) {
    filters.push({ folderId: scope.folderId });
  }
  if (scope.docIds && scope.docIds.length > 0) {
    filters.push({ id: { in: scope.docIds } });
  }

  // 标签按"带引号匹配置"：tags / aiTags 存的是 JSON 数组字符串，
  // 加引号避免 `a` 命中 `ab`（与 search.ts 的标签过滤同口径）。
  const tag = scope.tag?.trim().toLowerCase();
  if (tag) {
    const needle = `"${tag}"`;
    filters.push({
      OR: [{ tags: { contains: needle } }, { aiTags: { contains: needle } }],
    });
  }

  if (scope.sinceDays) {
    filters.push({ updatedAt: { gte: new Date(now - scope.sinceDays * DAY_MS) } });
  }

  return filters;
}
