/**
 * 分享引用冻结的守卫（图片存储与加载策略方案 §3.6 / P3）：
 *
 * 1. 正文附件 id 提取（去重、只认站内附件 URL）；
 * 2. 巡检的删除闸：`protectedKeys`（分享冻结）过的文件即便无主也不删；
 * 3. 落点：发布路由在快照写入后冻结正文引用的附件，且只冻结未冻结的行（不刷新时间）。
 *
 * 注意（诚实标注）：`DocSnapshot` 随文档级联删除，所以本批不是"修复正文在、图 404"，
 * 而是把"分享引用"记成显式事实，让巡检与未来语义变化有据可依（见方案 §1.3）。
 *
 * 跑法：npx vitest run verify/attachment-frozen.test.ts
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { listInlineAttachmentIds } from "../src/lib/documents/image-externalize";
import { auditAttachments, type AuditRow } from "../src/lib/media/attachment-audit";

import { check } from "./_harness";

async function readSource(relative: string): Promise<string> {
  return readFile(path.join(process.cwd(), relative), "utf8");
}

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

async function main() {
  // ── 1. 正文附件 id 提取 ─────────────────────────────────────
  const ids = listInlineAttachmentIds(
    [
      "![图 1](/api/attachments/aaa)",
      "![图 2](/api/attachments/aaa)",
      '<img src="/api/attachments/bbb?w=960">',
      "![外链](https://example.com/x.png)",
      "![缩略图](/api/attachments/ccc.extra)",
    ].join("\n"),
  );
  check(
    "提取正文附件 id：去重、只认站内附件 URL",
    ids.length === 3 && ids.includes("aaa") && ids.includes("bbb") && ids.includes("ccc"),
    ids.join(","),
  );

  // ── 2. 巡检删除闸：冻结文件永不进 deletable ─────────────────
  const rows: AuditRow[] = [
    {
      id: "a1",
      storageKey: "k-frozen",
      size: 1,
      sha256: null,
      mime: "image/png",
      width: 1,
      height: 1,
      frozenAt: new Date(NOW),
    },
  ];
  const files = [
    { storageKey: "k-frozen", bytes: 1, mtimeMs: NOW - 48 * HOUR },
    { storageKey: "k-orphan", bytes: 1, mtimeMs: NOW - 48 * HOUR },
  ];
  const report = auditAttachments(rows, files, {
    now: NOW,
    orphanGraceMs: 24 * HOUR,
    protectedKeys: new Set(["k-frozen"]),
  });
  check(
    "保护集里的文件不删，其余过期无主照删",
    report.deletable.length === 1 && report.deletable[0].storageKey === "k-orphan",
    report.deletable.map((item) => item.storageKey).join(","),
  );

  // ── 3. 落点 ────────────────────────────────────────────────
  const publish = await readSource("src/app/api/documents/[id]/publish/route.ts");
  check(
    "发布路由在快照后冻结正文引用的附件",
    publish.includes("freezeInlineAttachments(doc.content") &&
      publish.indexOf("snapshotDocument(") < publish.indexOf("freezeInlineAttachments("),
    "",
  );

  const store = await readSource("src/lib/documents/image-externalize.ts");
  check(
    "只冻结未冻结的行（重复发布不刷新时间）",
    store.includes("where: { id: { in: ids }, ownerId: ctx.ownerId, frozenAt: null }"),
    "",
  );
  check(
    "不做解冻（没有把 frozenAt 写回 null 的路径）",
    !/data:\s*\{\s*frozenAt:\s*null/.test(store),
    "",
  );

  const auditScript = await readSource("scripts/audit-attachments.ts");
  check(
    "巡检脚本把 frozenAt 非空的行喂给保护集",
    auditScript.includes("protectedKeys: new Set(") &&
      auditScript.includes("row.frozenAt ? [row.storageKey] : []"),
    "",
  );
}

await main();
