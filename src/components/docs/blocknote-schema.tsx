"use client";

import { useMemo } from "react";
import {
  BlockNoteSchema,
  createCodeBlockSpec,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  defaultStyleSpecs,
} from "@blocknote/core";
import { codeBlockOptions as BN_CODE_OPTIONS } from "@blocknote/code-block";
import { createReactBlockSpec } from "@blocknote/react";

import type { Block } from "@/lib/chat/blocks-schema";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import {
  LOOM_BLOCK_TYPE,
  loomBlockPropSchema,
  type DocBlockNode,
} from "@/lib/documents/blocknote-serialize";

import { BlockScheduler } from "@/components/render/BlockScheduler";

/**
 * BlockNote 编辑面的 schema（从 BlockNoteDocEditor 抽出）：默认块 +
 * loomBlock（React 渲染版）。
 *
 * 围栏段 → Loom 块（BlockScheduler 渲染）。编辑面里**只读**（B 档拍板）：
 * 不挂齿轮/BlockEditPanel。原因——表单保存曾横跨「BN 节点 props.data
 * （渲染用）+ 围栏原文 props.raw（持久化用）」两个事实来源，实测反复丢数据
 * （diff 误当全量、data/raw 漂移、updateBlock 与 ProseMirror 的 DOM 竞态）。
 * 配置修改走「更多 → 源码模式」（原文是唯一事实来源）或让 AI 重新生成；
 * 对话区/阅读区的就地编辑不受影响。
 */
function LoomBlockView({ block }: { block: DocBlockNode }) {
  const props = (block as unknown as { props?: Record<string, unknown> }).props ?? {};
  const kind = String(props.kind ?? "");
  const raw = String(props.raw ?? "");

  // 从序列化层存好的 data 重建块（渲染语义与阅读面一致：同一 schema 平铺载荷）。
  const loomBlock = useMemo<Block | null>(() => {
    try {
      const data = JSON.parse(String(props.data ?? "{}"));
      return { kind, id: String(block.id), ...data } as Block;
    } catch {
      return { kind: "degraded", id: String(block.id), raw } as unknown as Block;
    }
  }, [block.id, kind, props.data, raw]);

  const parsedBlock = loomBlock as ParsedBlock | null;
  if (!parsedBlock) return null;

  return (
    // BN 的 .bn-block-content 是 flex；根容器不加 min-w-0 会按内容撑宽，
    // 内部 TableBlock 的 overflow-x-auto 就拿不到确定宽度（长表格溢出叠盖）。
    <div className="group/loomblock relative w-full min-w-0">
      <BlockScheduler block={parsedBlock} />
    </div>
  );
}

const loomBlockSpec = createReactBlockSpec(
  {
    type: LOOM_BLOCK_TYPE,
    propSchema: loomBlockPropSchema,
    content: "none",
  },
  {
    render: (props) => (
      <LoomBlockView block={props.block as unknown as DocBlockNode} />
    ),
  },
);

/**
 * 代码块语言白名单（方案 §14.2）：与 `lib/code-highlight.ts` 的按需加载
 * 语言包一一对应。不放开全量语言，避免下拉菜单变成"五十种没听过的语法"，
 * 也避免用户选中一个我们没有 token 语言包、高亮静默失败的选项。
 */
const SUPPORTED_LANGUAGES = [
  "text",
  "typescript",
  "tsx",
  "javascript",
  "jsx",
  "json",
  "shellscript",
  "css",
  "html",
  "python",
  "sql",
  "markdown",
  "yaml",
] as const;

const codeBlockOptions = {
  // 跟随官方默认（javascript），避免新建代码块的 markdown 围栏从
  // ```javascript 变成 ```text（存储口径不因高亮改版而漂移）。
  defaultLanguage: BN_CODE_OPTIONS.defaultLanguage,
  supportedLanguages: Object.fromEntries(
    SUPPORTED_LANGUAGES.filter((key) => key in BN_CODE_OPTIONS.supportedLanguages).map((key) => [
      key,
      BN_CODE_OPTIONS.supportedLanguages[key as keyof typeof BN_CODE_OPTIONS.supportedLanguages],
    ]),
  ),
};

/** 编辑器 schema：默认块 + 白名单代码块 + loomBlock（React 渲染版）。 */
export const liveSchema = new BlockNoteSchema({
  // createReactBlockSpec 返回工厂，schema 要的是 spec 实例——调用一次。
  blockSpecs: {
    ...defaultBlockSpecs,
    codeBlock: createCodeBlockSpec(codeBlockOptions as never),
    [LOOM_BLOCK_TYPE]: loomBlockSpec(),
  },
  inlineContentSpecs: defaultInlineContentSpecs,
  styleSpecs: defaultStyleSpecs,
});

export type LiveEditor = (typeof liveSchema)["BlockNoteEditor"];
