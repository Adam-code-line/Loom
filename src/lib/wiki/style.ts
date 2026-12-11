/**
 * 主题分类的视觉映射（纯函数，无 IO）。
 *
 * 分类色只从 `--chart-1..4` 里按 key 确定性取，分类图标只按名称关键词
 * 映射到固定的 lucide 字形——同一分类在首页导航、瓦片、右栏里永远同色同图标，
 * 刷新不会漂移，也不引入图片或 emoji（docs/04-知识区与Wiki/知识视图布局优化方案.md §4.2）。
 */

/** 可选分类色（全部来自 tokens.ts 的图表暖灰阶，浅深两套都有值）。 */
const ACCENT_VARS = ["--chart-1", "--chart-2", "--chart-3", "--chart-4"] as const;

export type CategoryIconKey =
  | "product"
  | "tech"
  | "meeting"
  | "design"
  | "research"
  | "writing"
  | "default";

/** FNV-1a 32 位：短 key 也能稳定散到 4 个色阶上。 */
function hashKey(key: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** 分类 key → CSS 变量名（形如 `--chart-2`，调用方自己拼 `hsl(var(...))`）。 */
export function categoryAccentVar(key: string): string {
  return ACCENT_VARS[hashKey(key) % ACCENT_VARS.length];
}

/** 分类 key/名称 → 固定图标档；只做关键词匹配，匹配不到用中性默认。 */
export function categoryIconKey(key: string, name: string): CategoryIconKey {
  const text = `${key} ${name}`.toLowerCase();
  if (/(产品|product)/.test(text)) return "product";
  if (/(技术|tech|工程|开发|code|前端|后端)/.test(text)) return "tech";
  if (/(会议|meeting|讨论|沟通)/.test(text)) return "meeting";
  if (/(设计|design|ui|ux|视觉)/.test(text)) return "design";
  if (/(研究|research|论文|调研)/.test(text)) return "research";
  if (/(写作|writing|文档|笔记)/.test(text)) return "writing";
  return "default";
}
