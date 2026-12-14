/**
 * 知识区 URL 降级观测（docs/04-知识区与Wiki/索引即分区方案.md D7，§5.9）。
 *
 * `?space=` 已随空间退役：旧链接一律忽略并回落「全部」，这里负责留痕。
 * 每个页面的 RSC 装配层调一次，surface 记页面（home/updates/unfiled/search/category）。
 */

import { logEvent } from "@/lib/observability";
import type { WikiQuery } from "./navigation";

export function logWikiQueryFallback(
  surface: string,
  query: Pick<WikiQuery, "legacySpace">,
): void {
  if (!query.legacySpace) return;
  logEvent("wiki.query", { surface, reason: "space_retired" });
}
