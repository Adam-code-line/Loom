/**
 * 附件巡检与哈希的守卫（图片存储与加载策略方案 §3.6 / P2）：
 *
 * 1. 五类判定：无主 / 缺失 / 大小不符 / 哈希不符 / 缺尺寸；
 * 2. 无主文件有 24h 宽限期（暂存态：文件先落盘、行后建）；
 * 3. 哈希只在两侧都有时比对（未回填的行不误报）；
 * 4. 落点：`saveAttachment` 统一算哈希，四个写入点都写 `sha256`；
 *    公开 `/api/health` 不掺容量数据，容量单独走登录态端点。
 *
 * 跑法：npx vitest run verify/attachment-audit.test.ts
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  auditAttachments,
  type AuditFile,
  type AuditRow,
} from "../src/lib/media/attachment-audit";

import { check } from "./_harness";

async function readSource(relative: string): Promise<string> {
  return readFile(path.join(process.cwd(), relative), "utf8");
}

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

function row(patch: Partial<AuditRow> & { id: string; storageKey: string }): AuditRow {
  return {
    size: 100,
    sha256: "hash-a",
    mime: "image/png",
    width: 10,
    height: 10,
    frozenAt: null,
    ...patch,
  };
}

function file(patch: Partial<AuditFile> & { storageKey: string }): AuditFile {
  return { bytes: 100, mtimeMs: NOW - 48 * HOUR, sha256: "hash-a", ...patch };
}

async function main() {
  // ── 1. 五类判定 ────────────────────────────────────────────
  const report = auditAttachments(
    [
      row({ id: "a1", storageKey: "k1" }), // 正常
      row({ id: "a2", storageKey: "k2" }), // 缺失
      row({ id: "a3", storageKey: "k3", size: 100 }), // 大小不符
      row({ id: "a4", storageKey: "k4" }), // 哈希不符
      row({ id: "a5", storageKey: "k5", width: null, height: null }), // 缺尺寸
      row({ id: "a6", storageKey: "k6", mime: "application/pdf", width: null, height: null }), // 非图片缺尺寸不算
    ],
    [
      file({ storageKey: "k1" }),
      file({ storageKey: "k3", bytes: 42 }),
      file({ storageKey: "k4", sha256: "hash-b" }),
      file({ storageKey: "k5" }),
      file({ storageKey: "k6", sha256: undefined }),
      file({ storageKey: "orphan-old", mtimeMs: NOW - 48 * HOUR }),
      file({ storageKey: "orphan-new", mtimeMs: NOW - HOUR }),
    ],
    { now: NOW, orphanGraceMs: 24 * HOUR },
  );

  check(
    "无主文件按盘上有、表里没有判定",
    report.orphans.map((item) => item.storageKey).sort().join(",") === "orphan-new,orphan-old",
    report.orphans.map((item) => item.storageKey).join(","),
  );
  check(
    "只有过了宽限期的无主文件才进 deletable",
    report.deletable.length === 1 && report.deletable[0].storageKey === "orphan-old",
    report.deletable.map((item) => item.storageKey).join(","),
  );
  check(
    "文件缺失只报告（不产生删除项）",
    report.missing.length === 1 && report.missing[0].attachmentId === "a2",
    `${report.missing.length}`,
  );
  check(
    "大小不符带出表盘两侧字节数",
    report.sizeMismatch.length === 1 &&
      report.sizeMismatch[0].db === 100 &&
      report.sizeMismatch[0].disk === 42,
    `${report.sizeMismatch.length}`,
  );
  check(
    "哈希不符只在两侧都有哈希时判定",
    report.hashMismatch.length === 1 && report.hashMismatch[0].attachmentId === "a4",
    `${report.hashMismatch.length}`,
  );
  check(
    "缺尺寸只针对图片 mime",
    report.metaMissing.length === 1 && report.metaMissing[0].attachmentId === "a5",
    report.metaMissing.map((item) => item.attachmentId).join(","),
  );

  // ── 2. 落点：哈希在唯一写盘点计算，四个写入点都写 ──────────
  const attachments = await readSource("src/lib/documents/attachments.ts");
  check(
    "saveAttachment 返回 storageKey + sha256，且写路径探磁盘余量",
    attachments.includes("export function sha256Hex(") &&
      attachments.includes("Promise<{ storageKey: string; sha256: string }>") &&
      attachments.includes("warnIfDiskLow()"),
    "",
  );

  const writers = [
    "src/app/api/uploads/route.ts",
    "src/lib/documents/image-externalize.ts",
    "src/lib/media/message-image-store.ts",
    "src/lib/wiki/clip.ts",
    "src/lib/inbox/ingest.ts",
  ];
  for (const writer of writers) {
    const source = await readSource(writer);
    check(`写入点写 sha256：${writer}`, source.includes("sha256"), "");
  }

  // ── 3. 巡检脚本默认 dry-run；容量端点要求登录态 ─────────────
  const auditScript = await readSource("scripts/audit-attachments.ts");
  check(
    "巡检脚本默认 dry-run，--apply 才删",
    auditScript.includes('process.argv.includes("--apply")') &&
      auditScript.includes("if (!APPLY)"),
    "",
  );

  const storageRoute = await readSource("src/app/api/health/storage/route.ts");
  const publicHealth = await readSource("src/app/api/health/route.ts");
  check(
    "容量观测单独走登录态端点，公开 /api/health 不掺容量数据",
    storageRoute.includes("sessionUser()") &&
      storageRoute.includes("401") &&
      !publicHealth.includes("uploadRoot"),
    "",
  );
}

await main();
