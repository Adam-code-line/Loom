import { readFileSync } from "node:fs";

import { check } from "./_harness";
import {
  ATTACHMENT_EXPORT_DIR,
  buildExportPlan,
  safeExportName,
  SHARED_EXPORT_DIR,
  type ExportAttachmentRow,
  type ExportDocRow,
} from "@/lib/documents/export-plan";
import type { FolderRow } from "@/lib/documents/folders";

/**
 * 全量导出（第二大脑能力补全方案 F4）的口径守卫。
 *
 * 锁的是纯函数层的结构口径：目录组织 / 重名消歧 / 快照排除 / 草稿保留 /
 * 正文逐字 / manifest 字段 / 附件映射。zip 打包与取数在路由，静态断言兜底。
 */

const VIEWER = "u1";
const NOW = Date.UTC(2026, 11, 20);

function doc(overrides: Partial<ExportDocRow> & { id: string }): ExportDocRow {
  return {
    title: "未命名文档",
    content: "# 正文\n",
    folderId: null,
    inbox: false,
    docKind: "note",
    tags: "[]",
    sourceDocIds: "[]",
    summary: "",
    sourceType: null,
    sourceUrl: null,
    ownerId: VIEWER,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function plan(
  docs: ExportDocRow[],
  folders: FolderRow[] = [],
  attachments: ExportAttachmentRow[] = [],
  scope: "mine" | "visible" = "mine",
) {
  return buildExportPlan({ viewerId: VIEWER, scope, docs, folders, attachments, exportedAt: NOW });
}

// ── 文件名安全（与单文档导出同源） ──
check("文件名：剔除路径分隔符与 Windows 保留字符", safeExportName('a/b\\c:d*e?f"g<h>i|j') === "a b c d e f g h i j");
check("文件名：空标题回落 document", safeExportName("   ") === "document");
check("文件名：超长截断 80", safeExportName("长".repeat(120)).length === 80);

// ── 目录组织：Folder 收纳树 ──
const folders: FolderRow[] = [
  { id: "f1", name: "项目", parentId: null, order: 0 },
  { id: "f2", name: "Loom", parentId: "f1", order: 0 },
];
{
  const p = plan(
    [doc({ id: "d1", title: "方案", folderId: "f2" }), doc({ id: "d2", title: "散页" })],
    folders,
  );
  check("目录：嵌套文件夹生成层级路径", p.files[0].path === "项目/Loom/方案.md");
  check("目录：无文件夹落包根", p.files[1].path === "散页.md");
  check("manifest：folderPath 记原始目录名", JSON.stringify(p.manifest.documents[0].folderPath) === JSON.stringify(["项目", "Loom"]));
}
{
  const p = plan([doc({ id: "d1", title: "他人文档", ownerId: "u2" })], [], [], "visible");
  check("目录：他人可见文档落共享文档/", p.files[0].path === `${SHARED_EXPORT_DIR}/他人文档.md`);
}
{
  const p = plan([doc({ id: "d1", title: "同名" }), doc({ id: "d2", title: "同名" }), doc({ id: "d3", title: "同名" })]);
  check("重名消歧：2 / 3 后缀", p.files.map((f) => f.path).join("|") === "同名.md|同名 2.md|同名 3.md");
}

// ── 范围口径：含草稿、排除快照 ──
{
  const p = plan([
    doc({ id: "d1", title: "知识库索引", docKind: "index" }),
    doc({ id: "d2", title: "真索引", docKind: "index" }),
    doc({ id: "d3", title: "草稿", inbox: true }),
  ]);
  check("快照排除：全局《知识库索引》不进包", p.files.every((f) => f.docId !== "d1"));
  check("正式索引页保留", p.files.some((f) => f.docId === "d2"));
  check("草稿保留且 manifest 标 inbox", p.manifest.documents.find((d) => d.id === "d3")?.inbox === true);
}

// ── 正文逐字（content 是唯一事实源） ──
{
  const raw = "---\ntitle: 带 front-matter 的原文\n---\n```chart\n{}\n```\n";
  const p = plan([doc({ id: "d1", content: raw })]);
  check("正文逐字原样，不加 front-matter / 不清洗", p.files[0].content === raw);
}

// ── manifest 字段 ──
{
  const p = plan([
    doc({
      id: "d1",
      title: "方案",
      tags: '["架构","决策"]',
      sourceDocIds: '["s1","s2"]',
      docKind: "analysis",
      sourceType: "clip",
      sourceUrl: "https://example.com/post",
      summary: "一句话摘要",
    }),
  ]);
  const m = p.manifest;
  const entry = m.documents[0];
  check("manifest：generator / version / scope", m.generator === "loom" && m.version === 1 && m.scope === "mine");
  check("manifest：tags 与 sourceDocIds 解析成数组", JSON.stringify(entry.tags) === JSON.stringify(["架构", "决策"]) && JSON.stringify(entry.sourceDocIds) === JSON.stringify(["s1", "s2"]));
  check("manifest：时间为 ISO 字符串", entry.createdAt === new Date(NOW).toISOString());
  check("manifest：provenance 与摘要保留", entry.sourceType === "clip" && entry.sourceUrl === "https://example.com/post" && entry.summary === "一句话摘要");
  check("manifest：path 与文件条目一致", entry.path === p.files[0].path);
}

// ── 附件映射 ──
{
  const att = (id: string, documentId: string | null): ExportAttachmentRow => ({
    id,
    storageKey: `${id.padEnd(36, "0")}.png`,
    originalName: "截图.png",
    mime: "image/png",
    size: 1024,
    documentId,
  });
  const p = plan(
    [doc({ id: "d1" })],
    [],
    [att("a1", "d1"), att("a2", "dX"), att("a3", null)],
  );
  check("附件：只带导出文档引用到的", p.attachments.length === 1 && p.attachments[0].attachmentId === "a1");
  check("附件：路径 = attachments/<storageKey>", p.attachments[0].path === `${ATTACHMENT_EXPORT_DIR}/${p.attachments[0].storageKey}`);
  check("附件：manifest 记站内 URL 映射", p.manifest.attachments[0].url === "/api/attachments/a1");
  check("附件：孤立与他文档附件不带", p.manifest.attachments.every((a) => a.id !== "a2" && a.id !== "a3"));
}

// ── 路由静态口径 ──
const routeSrc = readFileSync("src/app/api/documents/export/route.ts", "utf8");
check("路由：登录闸 requireUser", routeSrc.includes("requireUser(req)"));
check("路由：visible 范围过可见性谓词", routeSrc.includes("docVisibleWhere(await loadVisibility(user.id))"));
check("路由：全集不 take（截断的备份不是备份）", !routeSrc.includes("take:"));
check("路由：附件缺失不挡导出，manifest 标注 + 留痕", routeSrc.includes("missingAttachments.push") && routeSrc.includes("docs.export.attachment_missing"));
check("路由：完成与中断都打事件", routeSrc.includes('logEvent("docs.export"') && routeSrc.includes('outcome: "aborted"'));

const singleSrc = readFileSync("src/app/api/documents/[id]/export/route.ts", "utf8");
check("单文档导出复用共享 safeExportName（B5）", singleSrc.includes("safeExportName(doc.title)"));