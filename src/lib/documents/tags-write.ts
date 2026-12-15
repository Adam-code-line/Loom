import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

/**
 * 标签的**后台写入通道**（docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md §3.1/§5.1）。
 *
 * 为什么单开一条而不是复用 `updateDocumentDerived`：
 *   - `tags` 是**用户数据**，进派生列白名单等于让任何后台流程都能改用户标签，
 *     所以白名单维持原样（列名只到搜索列为止）；
 *   - 但「AI 自动采用标签」是后台派生写：走 Prisma 的普通 update 会推进
 *     `updatedAt`，编辑器乐观锁 `baseUpdatedAt` 立刻失配，用户下一次保存必 409
 *     （与 `derived-write.ts` 里记录的是同一个故障）。
 *
 * 因此这里是**唯一允许后台写 tags 的地方**：raw UPDATE，不动 `updatedAt`，
 * 列固定为 `tags / aiTags / searchText`，不做通用化的按列白名单。
 *
 * 并发（PATCH 与人手动删标签同时发生）：调用方传 `expectedTags`（读到的旧 JSON），
 * 命中 0 行 = 期间被改过，重新读→合并→再写一次即可（与 `appendSourceDocIds` 同一套路）。
 */
export async function applyAdoptedTags(input: {
  docId: string;
  /** 合并后的有效标签（调用方用 `mergeAdoptedTags` / `reconcileManualTagEdit` 算好）。 */
  tags: readonly string[];
  /** 一并落库的检索列（必须按合并后的 tags 重算，否则"改了却搜不到"）。 */
  searchText: string;
  /** 是否顺带更新 `aiTags` 快照（语义生成写，回填不写）。 */
  aiTags?: readonly string[];
  /** 签收标签提案时一并写回拒绝名单（与 tags 同源，不拆两次写）。 */
  tagRejected?: readonly string[];
  /** compare-and-set：库里 `tags` 仍是这个 JSON 才写。 */
  expectedTags?: string;
  /** 传事务客户端可在签收事务内与状态抢占一起提交。 */
  tx?: Prisma.TransactionClient;
}): Promise<boolean> {
  const sets: Prisma.Sql[] = [
    Prisma.sql`"tags" = ${JSON.stringify(input.tags)}`,
    Prisma.sql`"searchText" = ${input.searchText}`,
  ];
  if (input.aiTags) sets.push(Prisma.sql`"aiTags" = ${JSON.stringify(input.aiTags)}`);
  if (input.tagRejected) {
    sets.push(Prisma.sql`"tagRejected" = ${JSON.stringify(input.tagRejected)}`);
  }
  const guard =
    input.expectedTags === undefined ? Prisma.empty : Prisma.sql` AND "tags" = ${input.expectedTags}`;
  const db = input.tx ?? prisma;
  const updated = await db.$executeRaw`
    UPDATE "Document" SET ${Prisma.join(sets)} WHERE "id" = ${input.docId}${guard}
  `;
  return updated > 0;
}
