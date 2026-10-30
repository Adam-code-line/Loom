/**
 * 打印数据库连通性与各表行数，本地调试用。
 *
 *   pnpm db:status
 *
 * 两处值得说明：
 *
 * 1. 脚本要自己加载 .env。tsx 不像 Next 那样自动读 .env，而 schema.prisma
 *    里写的是 env("DATABASE_URL")——不加载就会直接报"环境变量缺失"，
 *    那个报错看不出是"没配"还是"库没起来"，很耽误时间。
 * 2. 连接串要脱敏。调试时很想把 DATABASE_URL 打出来看连的是哪个库，
 *    但直接打会把密码一起输出。这里只留 host/port/库名。
 */

import process from "node:process";

import { PrismaClient } from "@prisma/client";

function redact(url: string | undefined): string {
  if (!url) return "(未配置 DATABASE_URL)";
  try {
    const u = new URL(url);
    if (u.password) u.password = "***";
    return u.toString();
  } catch {
    return "(无法解析，请检查 .env 里的 DATABASE_URL)";
  }
}

async function main(prisma: PrismaClient): Promise<boolean> {
  // .env 不存在时靠已有环境变量，所以这里失败不算错误。
  try {
    process.loadEnvFile();
  } catch {
    /* ignore */
  }

  console.log("目标  " + redact(process.env.DATABASE_URL));

  try {
    await prisma.$queryRaw`SELECT 1`;
    console.log("连接  ok");
  } catch (e) {
    const msg = e instanceof Error ? e.message.split("\n")[0] : String(e);
    console.log("连接  失败 — " + msg);
    console.log("");
    console.log("先确认服务在不在跑：");
    console.log("  Get-Service postgresql-x64-18");
    console.log("启动（管理员 PowerShell）：");
    console.log("  Start-Service postgresql-x64-18");
    return false;
  }

  const [
    conversation,
    message,
    block,
    artifact,
    snapshot,
    extension,
    modelConfig,
  ] = await Promise.all([
    prisma.conversation.count(),
    prisma.message.count(),
    prisma.block.count(),
    prisma.artifact.count(),
    prisma.snapshot.count(),
    prisma.extension.count(),
    prisma.modelConfig.count(),
  ]);

  const msgs = await prisma.message.findMany({ select: { content: true } });
  const chars = msgs.reduce((s, m) => s + m.content.length, 0);

  console.log("");
  console.log("表             行数");
  console.log("-------------  ----");
  const rows: Array<[string, number]> = [
    ["Conversation", conversation],
    ["Message", message],
    ["Block", block],
    ["Artifact", artifact],
    ["Snapshot", snapshot],
    ["Extension", extension],
    ["ModelConfig", modelConfig],
  ];
  for (const [table, n] of rows) {
    console.log(table.padEnd(14) + "  " + n);
  }
  console.log("");
  console.log("消息字符总量  " + chars.toLocaleString("en-US"));
  return true;
}

const prisma = new PrismaClient();

main(prisma)
  .then((ok) => {
    process.exitCode = ok ? 0 : 1;
  })
  .catch((e) => {
    console.error("ERR:", e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
