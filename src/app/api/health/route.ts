import { readFileSync } from "node:fs";
import path from "node:path";

import { NextResponse } from "next/server";

import { prisma } from "@/lib/db";

/**
 * GET /api/health
 *
 * 部署脚本、冒烟脚本与外部探活共用的存活检查（docs/06-工程与基础设施/部署规范化与自动化方案.md §4.7）。
 * 公开端点：只返回状态与版本，不返回任何环境变量、错误栈或用户数据。
 * 数据库不可达时返回 503，供发布失败分支自动回滚。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface BuildInfo {
  sha: string;
  builtAt: string | null;
}

/** 读取部署时写入 release 根目录的 `.loom-build.json`，没有则退回环境变量。 */
function readBuildInfo(): BuildInfo {
  try {
    const raw = readFileSync(path.join(process.cwd(), ".loom-build.json"), "utf8");
    const parsed = JSON.parse(raw) as { sha?: unknown; builtAt?: unknown };
    if (typeof parsed.sha === "string" && parsed.sha.trim()) {
      return {
        sha: parsed.sha.trim().slice(0, 64),
        builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : null,
      };
    }
  } catch {
    // 本地开发没有该文件：走环境变量兜底，不输出错误细节。
  }
  return { sha: (process.env.LOOM_BUILD_SHA ?? "unknown").slice(0, 64), builtAt: null };
}

export async function GET(): Promise<NextResponse> {
  let db: "up" | "down" = "up";
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    db = "down";
  }

  const { sha, builtAt } = readBuildInfo();
  return NextResponse.json(
    {
      ok: db === "up",
      db,
      sha,
      builtAt,
      ts: new Date().toISOString(),
    },
    {
      status: db === "up" ? 200 : 503,
      headers: { "Cache-Control": "no-store" },
    },
  );
}
