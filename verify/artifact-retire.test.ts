/**
 * 工件退役三步（§7，期⑤）回归。
 *
 * 行为断言：serializeArtifactToMarkdown 的还原质量（纯函数，不需要库）。
 * 静态断言：入口退役（转工件/整条转工件/提升为工件/创建端点）、补位
 * （块级与工件块的「存为文档」）、迁移通道（to-document 端点）、
 * themeId 口径（下拉退役，旧链接通路保留）。
 */
import { readFileSync } from "node:fs";

import { serializeArtifactToMarkdown } from "../src/lib/artifacts/serialize";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { ensureExtensions } from "../src/lib/extensions/loader";
import { check } from "./_harness";

ensureExtensions();

/* ── 序列化桥行为 ────────────────────────────────────────────────── */
const md = serializeArtifactToMarkdown([
  { id: "a", kind: "markdown", props: { source: "## 一段文字\n\n正文。" } },
  {
    id: "b",
    kind: "table",
    props: { title: "对比", columns: ["方案"], data: [{ 方案: "自建" }] },
  },
]);

check("markdown 节点原文直通（不套围栏）", md.includes("## 一段文字") && !md.includes("```markdown"));
const reparsed = parseBlocks(md);
check("块围栏能重新解析出 table", reparsed.some((b) => b.kind === "table"));
const t = reparsed.find((b) => b.kind === "table") as { title?: string } | undefined;
check("标题保真", t?.title === "对比");
check("多节点不粘连（围栏各自独立成段）", md.includes("```table") && md.indexOf("```table") > md.indexOf("一段文字"));
check("空数组返回空串", serializeArtifactToMarkdown([]) === "");
check("未注册 kind 原样序列化（诚实降级，不吞内容）", serializeArtifactToMarkdown([{ id: "x", kind: "nope", props: { a: 1 } }]).includes("```nope"));

/* ── 接线：入口退役 + 存为文档补位 + 迁移端点 + themeId 口径 ──────── */
const blockActions = readFileSync("src/components/chat/BlockActions.tsx", "utf8");
const artifactBlock = readFileSync("src/components/render/ArtifactBlock.tsx", "utf8");
const bubble = readFileSync("src/components/chat/MessageBubble.tsx", "utf8");
const shell = readFileSync("src/components/workspace/WorkspaceShell.tsx", "utf8");
const store = readFileSync("src/lib/artifacts/store.ts", "utf8");
const artifactsRoute = readFileSync("src/app/api/artifacts/route.ts", "utf8");
const docsRoute = readFileSync("src/app/api/documents/route.ts", "utf8");
const toDocRoute = readFileSync("src/app/api/artifacts/[id]/to-document/route.ts", "utf8");
const ctxSrc = readFileSync("src/components/render/block-context.tsx", "utf8");

check("块级「转工件」退役（promote 链路与创建调用都不在；注释里允许出现退役说明）", !blockActions.includes("draftFrom") && !blockActions.includes("createAndSave") && !blockActions.includes("usePromote") && !blockActions.includes("/workspace/"));
check("块级「存为文档」补位（messageId 由 BlockContext 提供）", blockActions.includes("BlockToDocButton") && blockActions.includes("ctx.messageId"));
check("「整条转工件」退役（动作条与消息动作行都不再引用）", !blockActions.includes("MessageToArtifactButton") && !bubble.includes("MessageToArtifactButton"));
check("ArtifactBlock「提升为工件」退役换「存为文档」（序列化桥直连，工作台跳转不在）", artifactBlock.includes("serializeArtifactToMarkdown") && !artifactBlock.includes("draftFromArtifactBlock") && !artifactBlock.includes("createAndSave") && !artifactBlock.includes("/workspace/"));
check("BlockContext 带 messageId（MessageBlockContext 绑定，预览/分享页不传自然降级）", ctxSrc.includes("messageId?: string"));
check("store 的 createAndSave 退役（新工件无处产生）", !store.includes("createAndSave"));
check("/api/artifacts 创建端点退役（只剩存量列表 GET）", artifactsRoute.includes("export const GET") && !artifactsRoute.includes("export const POST"));
check("documents 路由收编两种新形态（单块 / 直接写入）", docsRoute.includes("saveSingleBlock") && docsRoute.includes("createDocumentDirect"));
check("单块去重键用 messageId#blockId（同消息多块可分别进同一草稿）", docsRoute.includes("`${messageId}#${blockId}`"));
check("to-document 端点：事务里建文档 + 删工件（转完即删，用户拍板）", toDocRoute.includes("$transaction") && toDocRoute.includes("artifact.delete") && toDocRoute.includes("serializeArtifactToMarkdown"));
check("工作台：主题下拉退役（新发布走冻结偏好），转为文档按钮挂上", !shell.includes("PREVIEW_THEMES.map") && shell.includes("to-document") && shell.includes("转为文档"));
check("工作台仍对存量工件应用旧主题变量（旧视觉不塌）", shell.includes("themeVars"));
