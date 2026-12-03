/**
 * 存量工件一键转文档（UI 重设计 P1：工件线退役）。
 *
 * 工件实体已无入口（转工件 / 提升为工件 / 创建端点均已退役）。工作台与
 * 迁移端点拆除前，用这个脚本把 `Artifact` 表里的存量转成正式文档，
 * 语义与旧 `POST /api/artifacts/[id]/to-document` 完全一致：
 *
 *   序列化 blocks → 建 Document（事务内建稿 + 删工件）→ 版本快照 + 语义调度。
 *
 * 用法：
 *   npx tsx scripts/retire-artifacts.ts --dry-run      # 先看清单，不动库
 *   npx tsx scripts/retire-artifacts.ts                # 备份 JSON → 逐件迁移
 *   npx tsx scripts/retire-artifacts.ts --user a@b.c   # 只迁某个账号的
 *
 * 安全：
 *   - 真跑之前先把全部工件 + 快照导出到 data/artifacts-backup-<ts>.json
 *     （data/ 在 .gitignore 里），可人工回放；
 *   - 删除工件会级联删掉它的发布快照（旧分享链接随之失效，退役的既定代价）；
 *   - 没有可转换内容（空工件的损坏数据）不删，列出来人工处理；
 *   - 幂等：迁完重跑为空集。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";

import { PrismaClient } from "@prisma/client";

import { serializeArtifactToMarkdown } from "../src/lib/artifacts/serialize";
import { docWriteData } from "../src/lib/db-mappers";
import { scheduleSemantics } from "../src/lib/context/semantics";
import { snapshotDocument } from "../src/lib/documents/revisions";
import { createDoc } from "../src/lib/documents/types";

interface Node {
  id: string;
  kind: string;
  props: Record<string, unknown>;
}

/** 与旧 db-mappers.parseBlockNodes 同规则：坏数据退化为空，不抛错。 */
function parseNodes(raw: string): Node[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((value): value is Node => {
      if (typeof value !== "object" || value === null) return false;
      const node = value as Record<string, unknown>;
      return (
        typeof node.id === "string" &&
        typeof node.kind === "string" &&
        typeof node.props === "object" &&
        node.props !== null
      );
    });
  } catch {
    return [];
  }
}

interface Options {
  dryRun: boolean;
  userEmail?: string;
}

function parseArgs(argv: string[]): Options {
  const options: Options = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--user") {
      options.userEmail = argv[i + 1];
      i += 1;
    }
  }
  return options;
}

async function main(): Promise<void> {
  try {
    process.loadEnvFile();
  } catch {
    /* .env 可缺省：靠已注入的环境变量 */
  }

  const options = parseArgs(process.argv.slice(2));
  const prisma = new PrismaClient();

  try {
    let ownerId: string | undefined;
    if (options.userEmail) {
      const user = await prisma.user.findUnique({
        where: { email: options.userEmail },
        select: { id: true },
      });
      if (!user) {
        console.error(`找不到用户：${options.userEmail}`);
        process.exitCode = 1;
        return;
      }
      ownerId = user.id;
    }

    const artifacts = await prisma.artifact.findMany({
      where: ownerId ? { ownerId } : undefined,
      orderBy: { createdAt: "asc" },
    });

    console.log(`工件总数：${artifacts.length}${options.dryRun ? "（dry-run，不会改动）" : ""}`);

    if (artifacts.length === 0) {
      console.log("没有需要迁移的工件。");
      return;
    }

    // 备份先行：真跑前把工件与快照整表相关行导出，迁移出错可人工回放。
    if (!options.dryRun) {
      const snapshots = await prisma.snapshot.findMany({
        where: { artifactId: { in: artifacts.map((a) => a.id) } },
      });
      const dir = "data";
      mkdirSync(dir, { recursive: true });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const file = join(dir, `artifacts-backup-${stamp}.json`);
      writeFileSync(
        file,
        JSON.stringify({ exportedAt: new Date().toISOString(), artifacts, snapshots }, null, 2),
        "utf8",
      );
      console.log(`已备份 ${artifacts.length} 件工件、${snapshots.length} 条快照 → ${file}`);
    }

    let migrated = 0;
    let skipped = 0;

    for (const artifact of artifacts) {
      const nodes = parseNodes(artifact.blocks);
      const content = serializeArtifactToMarkdown(nodes);
      const flag = artifact.shareId ? `（已发布 /p/${artifact.shareId}，快照将随工件级联删除）` : "";

      if (!content.trim()) {
        skipped += 1;
        console.log(`跳过 ${artifact.id}「${artifact.name}」：没有可转换的内容${flag}`);
        continue;
      }

      console.log(
        `${options.dryRun ? "将迁移" : "迁移"} ${artifact.id}「${artifact.name}」→ ` +
          `${nodes.length} 块 / ${content.length} 字${flag}`,
      );
      if (options.dryRun) {
        migrated += 1;
        continue;
      }

      const doc = createDoc({
        // 标题沿用工件名（用户在仓库里起的名字，直接进文档列表）。
        title: artifact.name.trim().slice(0, 40) || "未命名文档",
        content,
        inbox: false,
      });

      const row = await prisma.$transaction(async (tx) => {
        const created = await tx.document.create({
          data: { ...docWriteData(doc), ownerId: artifact.ownerId },
        });
        await tx.artifact.delete({ where: { id: artifact.id } });
        return created;
      });

      await snapshotDocument(row.id, "转自工件", artifact.ownerId);
      scheduleSemantics(row.id, 0);
      migrated += 1;
    }

    console.log(
      `\n完成：${options.dryRun ? "待迁移" : "已迁移"} ${migrated} 件，跳过 ${skipped} 件。`,
    );
    if (!options.dryRun) {
      console.log("工件表已清空存量；旧分享链接（/p/...）随快照删除失效。");
    }
  } finally {
    await prisma.$disconnect();
  }
}

void main();
