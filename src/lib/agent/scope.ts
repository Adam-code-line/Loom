import type { Prisma } from "@prisma/client";

import type { TaskKind, TaskScope } from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;

/** 任务作用域支持的全部字段（`SCOPE_APPLICABLE` 的取值域）。 */
export const SCOPE_FIELDS = ["inboxOnly", "folderId", "tag", "docIds", "sinceDays"] as const;
export type ScopeField = (typeof SCOPE_FIELDS)[number];

/**
 * 各 kind 实际消费的作用域字段（唯一来源）。
 *
 * 规则：不在名单里的字段**显式传了就拒绝**（建任务侧抛错 → API 422），
 * 不再静默忽略；提示词按同一张表描述作用域，避免「说了限定收件箱、预计算却没过滤」
 * 的静默失效。
 *
 * - inbox_triage：天然只看草稿，其余字段用于收窄候选；
 * - lint_audit / daily_brief / wiki_compile：候选集统一叠加 inboxOnly 收件箱过滤
 *   （wiki_compile 的候选限正式文档，只看收件箱时没有可编译候选，素材会如实说明）；
 * - wiki_organize：整理的是索引结构，不消费任何文档作用域字段；
 * - custom：自由目标，全部字段可用。
 */
export const SCOPE_APPLICABLE: Record<TaskKind, readonly ScopeField[]> = {
  inbox_triage: SCOPE_FIELDS,
  lint_audit: SCOPE_FIELDS,
  daily_brief: SCOPE_FIELDS,
  wiki_compile: SCOPE_FIELDS,
  wiki_organize: [],
  custom: SCOPE_FIELDS,
};

function hasScopeField(scope: TaskScope, field: ScopeField): boolean {
  switch (field) {
    case "inboxOnly":
      return scope.inboxOnly === true;
    case "folderId":
      return Boolean(scope.folderId);
    case "tag":
      return Boolean(scope.tag);
    case "docIds":
      return Boolean(scope.docIds && scope.docIds.length > 0);
    case "sinceDays":
      return Boolean(scope.sinceDays && scope.sinceDays > 0);
  }
}

/** 该 kind 不适用、但用户显式传入的作用域字段（非空 → 建任务 422，不再静默丢弃）。 */
export function unsupportedScopeFields(kind: TaskKind, scope: TaskScope): ScopeField[] {
  const allowed = SCOPE_APPLICABLE[kind] ?? [];
  return SCOPE_FIELDS.filter(
    (field) => hasScopeField(scope, field) && !allowed.includes(field),
  );
}

/**
 * 把任务作用域翻译成 Prisma where 片段（所有 precompute 共用，B0）。
 *
 * 作用域只负责**收窄**：空 scope 返回空数组，默认范围由各 kind 自己决定；
 * inboxOnly / tag / folderId / docIds / sinceDays 一律在这里生效，不再散落在分支里
 * （优化建议 §3.2：作用域不准会让预算与"别碰真实文档"的安全假设一起松动）。
 *
 * 纯函数（只构造对象、不查库），verify 可直测。
 */
export function scopeFilters(
  scope: TaskScope,
  now: number = Date.now(),
): Prisma.DocumentWhereInput[] {
  const filters: Prisma.DocumentWhereInput[] = [];

  if (scope.inboxOnly) {
    filters.push({ inbox: true });
  }
  if (scope.folderId) {
    filters.push({ folderId: scope.folderId });
  }
  if (scope.docIds && scope.docIds.length > 0) {
    filters.push({ id: { in: scope.docIds } });
  }

  // 标签按"带引号匹配置"：tags 存的是 JSON 数组字符串，
  // 加引号避免 `a` 命中 `ab`（与 search.ts 的标签过滤同口径）。只读有效 tags。
  const tag = scope.tag?.trim().toLowerCase();
  if (tag) {
    const needle = `"${tag}"`;
    filters.push({ tags: { contains: needle } });
  }

  if (scope.sinceDays) {
    filters.push({ updatedAt: { gte: new Date(now - scope.sinceDays * DAY_MS) } });
  }

  return filters;
}
