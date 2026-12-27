/**
 * 脚本的环境变量预载（必须在任何应用模块之前 import）。
 *
 * 背景：`lib/db.ts` 在模块求值时就读取 `DATABASE_URL`，脚本又是独立进程，
 * 不经过 Next 的自动 .env 加载。顺序模仿 Next：`.env` → `.env.local`（后者覆盖）。
 *
 * 用法：把它放在其它 import 之前——
 *   import "./_env";
 *   import { prisma } from "../src/lib/db";
 */
import process from "node:process";

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 缺文件时靠已有环境变量 */
  }
}
