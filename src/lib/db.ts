import path from "node:path";

import { PrismaClient } from "@prisma/client";

/**
 * Prisma 客户端单例。
 *
 * 两个必须处理的坑：
 *
 * 1. **开发环境热重载会重复 new PrismaClient**，每个实例都持有自己的连接池，
 *    很快就会打满 SQLite 的连接数并报 "Too many connections"。
 *    因此把实例挂到 globalThis 上复用。
 *
 * 2. **DATABASE_URL 没配时不能直接崩**。
 *    schema 里写的是 env("DATABASE_URL")，一旦缺失，`new PrismaClient()` 会在
 *    第一次查询时才抛错，报错信息（"Environment variable not found"）离现场很远，
 *    排查成本高。这里给一个指向 <项目根>/data/app.db 的绝对路径兜底，
 *    让"克隆下来就能跑"成立；`.env.local` 里配了就优先用配置值。
 *
 * 注意：兜底值必须是**绝对路径**。Prisma 对相对路径 SQLite URL 的解析基准是
 * schema 文件所在目录，而运行时的工作目录可能不同，用相对路径会得到两个不同的库。
 */

function fallbackDatabaseUrl(): string {
  const file = path.join(process.cwd(), "data", "app.db").replace(/\\/g, "/");
  return `file:${file}`;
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
    // 只把 error 级别打到日志：SQLite 本地开发时 query 日志噪声太大。
    log: ["error"],
  });

if (process.env.NODE_ENV !== "production") {
  globalForPrisma.__loomPrisma = prisma;
}
