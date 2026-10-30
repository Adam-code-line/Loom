import { PrismaClient } from "@prisma/client";

/**
 * Prisma 客户端单例。
 *
 * 两个必须处理的坑：
 *
 * 1. **开发环境热重载会重复 new PrismaClient**，每个实例都持有自己的连接池，
 *    很快就会打满数据库连接数并报 "Too many connections"。
 *    因此把实例挂到 globalThis 上复用。
 *
 * 2. **DATABASE_URL 没配时要给出能看懂的报错**。
 *    schema 里写的是 env("DATABASE_URL")，一旦缺失，`new PrismaClient()` 会在
 *    第一次查询时才抛错（"Environment variable not found"），离现场很远。
 *    这里给一个指向本地 PostgreSQL 的兜底串，让报错落在"认证失败 / 连不上"
 *    而不是"变量没配"上——后者会让人以为是代码问题。`.env.local` 里配了就优先用。
 *
 * 注意：换成 PostgreSQL 之后就没有"零配置跑起来"这回事了——连接必须带凭据，
 * 所以兜底串里不含密码，本地开发请在 `.env.local` 配完整的 DATABASE_URL。
 * （`data/app.db` 是迁移前的 SQLite 库，已不再使用，仅作备份保留。）
 */

function fallbackDatabaseUrl(): string {
  return "postgresql://postgres@localhost:5432/loom?schema=public";
}

const databaseUrl = process.env.DATABASE_URL || fallbackDatabaseUrl();

if (!process.env.DATABASE_URL) {
  // 只在缺失时提示一次，避免刷屏；不是错误，因为兜底值是可用。
  // eslint-disable-next-line no-console
  console.info(`[loom] DATABASE_URL 未配置，使用默认库：${databaseUrl}`);
}

const globalForPrisma = globalThis as unknown as {
  __loomPrisma?: PrismaClient;
};

export const prisma =
  globalForPrisma.__loomPrisma ??
  new PrismaClient({
    datasources: { db: { url: databaseUrl } },
    // 只把 error 级别打到日志：本地开发时 query 日志噪声太大。
    log: ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__loomPrisma = prisma;
}
