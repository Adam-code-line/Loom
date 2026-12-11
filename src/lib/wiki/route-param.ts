/**
 * 动态路由段解码（docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md §四 P0）。
 *
 * 当前 Next 15 会把动态段参数 percent-encode 后传给页面：
 * `tag:前端` → `tag%3A%E5%89%8D%E7%AB%AF`。分类门户 / 种子页拿参数直接
 * 与原始 key 比对会永远不相等，从而误触发 `notFound()`。
 *
 * 这里统一解码一次：
 * - 仅当包含 `%` 时尝试 `decodeURIComponent`，避免把字面 `%` 误判为编码；
 * - 解码失败（名称里有字面 `%`，如 `100%`）原样返回，不抛错；
 * - 对已解码值幂等（`tag:前端` 没有 `%`，直接返回自身），
 *   未来 Next 改回解码行为也不会坏。
 */
export function decodeRouteSegment(value: string): string {
  if (!value.includes("%")) return value;
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}
