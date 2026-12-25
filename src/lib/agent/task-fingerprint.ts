import { contentHash } from "@/lib/wiki/content-hash";

/**
 * 素材指纹（`主题页重复编译防护与合并方案` §4.2，P2）。
 *
 * 一句话：同一批文档（顺序无关、去重）永远得到同一个指纹，用来识别
 * 「不同标签、同一批素材」的在途编译任务——tag 级去重便宜但漏判这一种。
 *
 * 放在独立文件而不是 queue/compile-queue 里：两边都要用，而 compile-queue
 * 依赖 queue（`createAgentTask`），反向 import 会成环。
 */
export function fingerprintOf(docIds: readonly string[]): string {
  return contentHash([...new Set(docIds)].sort().join(","));
}
