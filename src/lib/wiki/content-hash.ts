import { createHash } from "node:crypto";

/**
 * content 哈希：sha1 前 16 位，够做判据（不是安全场景）。
 *
 * 从 semantics.ts 抽到这里（智库实施方案 P2）：体检纯函数（lib/wiki/lint.ts）
 * 只需要这一个函数，不该为它拖进整条语义生成链（prisma / provider / ingest）。
 * semantics.ts 的 hashContent 改为从这里引——算法唯一事实来源还是只有一处。
 */
export function contentHash(content: string): string {
  return createHash("sha1").update(content).digest("hex").slice(0, 16);
}
