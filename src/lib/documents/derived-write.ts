import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

/**
 * 文档**派生字段**的后台写入通道（语义字段 / 检索列 / 向量）。
 *
 * ⚠️ 必须走这里而不是 `prisma.document.update`：Prisma 的 `@updatedAt` 在
 * 任何 update 都会推进 `updatedAt`，而后台派生写（PATCH 5s 防抖后的语义
 * 生成、向量落库）与用户编辑无关——它一旦推进 updatedAt，编辑器的乐观锁
 * `baseUpdatedAt` 就失配，用户下一次保存必然 409「这份文档在别处改过了」
 * （实测故障：每编辑一次弹一次冲突）。列表的「最近编辑」排序也会乱跳。
 *
 * raw UPDATE 不经过 Prisma 客户端，`updatedAt` 保持原值；列名白名单防误写
 * 用户数据字段（title/content 等），那些只允许走 PATCH 的用户写入路径。
 * 文档可能刚被删：更新 0 行不报错，返回 false 让调用方静默。
 */
const DERIVED_COLUMNS = new Set([
  "semanticsHash",
  "semanticsStatus",
  "summary",
  "aiTags",
  "docKind",
  "searchText",
  "docEmbedding",
  "docEmbeddingHash",
]);

export async function updateDocumentDerived(
  docId: string,
  data: Record<string, string | null>,
): Promise<boolean> {
  const entries = Object.entries(data).filter(
    ([key, value]) =>
      DERIVED_COLUMNS.has(key) && (value === null || typeof value === "string"),
  );
  if (entries.length === 0) return false;
  const sets = Prisma.join(
    // 列名不能参数化，只能 raw 拼进 SQL——key 已被上面的白名单滤过，安全。
    entries.map(([key, value]): Prisma.Sql => Prisma.sql`${Prisma.raw(`"${key}"`)} = ${value}`),
  );
  const updated = await prisma.$executeRaw`UPDATE "Document" SET ${sets} WHERE "id" = ${docId}`;
  return updated > 0;
}
