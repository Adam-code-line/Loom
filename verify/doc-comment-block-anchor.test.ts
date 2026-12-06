import { readFileSync } from "node:fs";

import {
  blockSignature,
  bnContentTypeToKind,
  buildAnchorPayload,
  tagToBlockKind,
} from "@/lib/documents/comment-anchor";

import { check } from "./_harness";

/**
 * 块级评论锚点（方案 B）：评论挂在**渲染块**上，用 kind + 块指纹 + 引文
 * 定位，不再依赖 span 下标（纯文本文档里那会把所有段落塌成第 0 块）。
 */

/* ── 纯函数 ───────────────────────────────────────────────────── */

check("BlockNote 内容类型 → 语义块类型", (() => {
  return (
    bnContentTypeToKind("codeBlock") === "code" &&
    bnContentTypeToKind("paragraph") === "paragraph" &&
    bnContentTypeToKind("heading") === "heading" &&
    bnContentTypeToKind("bulletListItem") === "list" &&
    bnContentTypeToKind("image") === "image" &&
    bnContentTypeToKind("unknownThing") === "markdown"
  );
})());

check("只读 HTML 标签 → 语义块类型", (() => {
  return (
    tagToBlockKind("pre") === "code" &&
    tagToBlockKind("P") === "paragraph" &&
    tagToBlockKind("h2") === "heading" &&
    tagToBlockKind("li") === "list" &&
    tagToBlockKind("blockquote") === "quote" &&
    tagToBlockKind("img") === "image" &&
    tagToBlockKind("div") === "markdown"
  );
})());

check("块指纹确定 + 区分不同块", (() => {
  const a = blockSignature("```ts\nconst a = 1;\n```");
  const b = blockSignature("```ts\nconst a = 1;\n```");
  const c = blockSignature("```ts\nconst b = 2;\n```");
  return a === b && a !== c && a.length > 0;
})());

check("块级草稿拼装：kind + 指纹 + 引文，不带 seq", (() => {
  const payload = buildAnchorPayload(
    {
      seq: null,
      blockKind: "code",
      blockSig: "deadbeef",
      hint: "consta=1;",
      quote: "const a = 1;",
      start: 0,
      end: 12,
    },
    { spanKinds: [], spanHashes: [], spanRaws: [] },
  );
  return Boolean(
    payload &&
      payload.kind === "code" &&
      payload.hash === "deadbeef" &&
      payload.hint === "consta=1;" &&
      payload.quote === "const a = 1;" &&
      payload.start === 0 &&
      payload.end === 12 &&
      !("seq" in payload),
  );
})());

check("整篇评论（无块类型、无 seq）不生成锚点", (() => {
  return (
    buildAnchorPayload(
      { seq: null },
      { spanKinds: [], spanHashes: [], spanRaws: [] },
    ) === null
  );
})());

check("旧锚点路径仍可用：seq + span 原文 → 三元组 + 引文", (() => {
  const payload = buildAnchorPayload(
    { seq: 0, hint: "项目背景" },
    {
      spanKinds: ["markdown"],
      spanHashes: ["hash0"],
      spanRaws: ["## 项目背景\n\n这是一个长段落，讲项目的来龙去脉。"],
    },
  );
  return Boolean(
    payload &&
      payload.seq === 0 &&
      payload.kind === "markdown" &&
      payload.hash === "hash0" &&
      payload.hint === "项目背景" &&
      Boolean(payload.quote),
  );
})());

/* ── 组件接线契约（防止回退到 span 下标） ──────────────────────── */

check("选区捕获按语义块取类型/指纹（不再换算 span）", (() => {
  const src = readFileSync("src/components/docs/useDomSelectionComment.ts", "utf8");
  return (
    src.includes("bnContentTypeToKind") &&
    src.includes("tagToBlockKind") &&
    src.includes("blockSignature") &&
    src.includes("blockKind") &&
    src.includes("blockSig")
  );
})());

check("块悬停评论迁到块级锚点（不再用 matchSpanSeqForBlock）", (() => {
  const src = readFileSync("src/components/docs/useBnAnnotations.ts", "utf8");
  return (
    !src.includes("matchSpanSeqForBlock") &&
    src.includes("blockSignature") &&
    src.includes("bnContentTypeToKind") &&
    src.includes("hintMatches")
  );
})());

check("定位对新锚点走全正文引文搜索，旧锚点保留 seq 路径", (() => {
  const src = readFileSync("src/components/docs/useDocCommentHighlights.ts", "utf8");
  return (
    src.includes("isLegacyAnchor") &&
    src.includes("anchor.quote") &&
    src.includes("for (const element of blocks)")
  );
})());

check("选区评论用就地浮层而非打开右侧面板", (() => {
  const src = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
  return (
    src.includes("InlineCommentComposer") &&
    src.includes("openSelectionComposer") &&
    src.includes("onEditorSelectionComment")
  );
})());
