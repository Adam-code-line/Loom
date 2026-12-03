/**
 * loom-mcp skill 配套脚本：解析身份 + 生成三客户端 MCP 配置。
 *
 *   node .qoder/skills/loom-mcp/scripts/mcp-config.mjs           # 列出用户
 *   node .qoder/skills/loom-mcp/scripts/mcp-config.mjs <邮箱>    # 生成配置
 *
 * 必须在项目根目录运行（依赖 node_modules 与 .env）。
 * 输出对 LLM 友好：成功给 JSON，失败给一句原因 + 修复命令。
 */

import { createRequire } from "node:module";
import process from "node:process";

const require = createRequire(import.meta.url);

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 缺文件靠已有环境变量 */
  }
}

function fail(msg) {
  console.error(`✗ ${msg}`);
  process.exit(1);
}

let PrismaClient;
try {
  ({ PrismaClient } = require("@prisma/client"));
} catch {
  fail("依赖未安装。先跑：pnpm install && pnpm db:generate");
}

const prisma = new PrismaClient();
const email = process.argv[2]?.trim();

try {
  const users = await prisma.user.findMany({
    select: { email: true, _count: { select: { documents: true } } },
  });
  if (users.length === 0) {
    fail("库里没有用户。先 pnpm dev 起服务，浏览器打开 /login 登录一次再来。");
  }

  if (!email) {
    console.log("库里的用户（邮箱 | 文档数）：");
    for (const u of users) console.log(`  ${u.email} | ${u._count.documents}`);
    console.log("\n选定邮箱后重跑：node .qoder/skills/loom-mcp/scripts/mcp-config.mjs <邮箱>");
    process.exit(0);
  }

  const user = users.find((u) => u.email === email);
  if (!user) fail(`查无此人：${email}。可用邮箱见不带参数的运行输出。`);

  const root = process.cwd().replace(/\\/g, "/");
  const server = {
    command: "node",
    args: [`${root}/node_modules/tsx/dist/cli.mjs`, `${root}/scripts/mcp-server.ts`],
    cwd: root,
    env: { LOOM_MCP_USER: email },
  };

  console.log(`✓ 身份：${email}（${user._count.documents} 篇文档）\n`);
  console.log("== Qoder（manage_app_mcp add 的 config 参数，name=loom，scopeKind=user）==");
  console.log(JSON.stringify(server, null, 2));
  console.log("\n== Cursor / Claude Desktop（mcpServers 配置原文）==");
  console.log(JSON.stringify({ mcpServers: { loom: server } }, null, 2));
  console.log("\n提示：Windows 下客户端若报找不到 node，把 command 换成绝对路径（where node 可查）。");
} catch (e) {
  const msg = String(e?.message ?? e);
  if (msg.includes("Can't reach database") || msg.includes("ECONNREFUSED")) {
    fail("数据库连不上。先跑：docker compose up -d，再 pnpm db:status 确认。");
  }
  fail(msg.slice(0, 200));
} finally {
  await prisma.$disconnect().catch(() => {});
}