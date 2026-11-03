"use client";

import { useMemo } from "react";

import { BlockScheduler } from "@/components/render/BlockScheduler";
import { parseBlocks } from "@/lib/chat/blocks-parser";

/**
 * 文档正文：content → 块 → 渲染。
 *
 * 两个刻意的"不"：
 *
 *  1. **不包 `BlockContextProvider`**。`block-context.tsx` 的默认值是 `INERT`
 *     （`ask` 空实现、`canAsk/canPatch` 全 false），所以图表点击追问、表格点行追问、
 *     表单提交在这里**自动**退化成纯展示。这正是决策 #5 要的"只读降级"——
 *     既有机制，不是新写的分支。硬塞一个空 provider 反而会让人以为这里"应该"能交互。
 *
 *  2. **不套 ChatBlock**。ChatBlock 带操作条与就地编辑面板，那些都依赖
 *     "写回消息原文"；文档的写路径是 P1 的另一套（序列化回 content），现在不混进来。
 *
 * `messageId: docId` 只是让块缓存按文档分桶——同一段文字在对话与文档里
 * 偏移相同，不分桶会互相覆盖缓存（与 MessageBubble 的做法一致）。
 */
export function DocumentBody({
  docId,
  content,
}: {
  docId: string;
  content: string;
}) {
  const blocks = useMemo(
    () => parseBlocks(content, { messageId: docId }),
    [content, docId],
  );

  if (blocks.length === 0) {
    return (
      <p className="rounded-xl border border-dashed border-foreground/15 px-4 py-6 text-center text-xs text-muted-foreground">
        这份文档还没有内容
      </p>
    );
  }

  return (
    <div className="space-y-3">
      {blocks.map((block) => (
        <BlockScheduler key={block.id} block={block} />
      ))}
    </div>
  );
}
