"use client";

import { getBlock } from "@/lib/extensions/registry";
import type { ComponentBlockT } from "@/lib/chat/blocks-schema";

/**
 * 组件块渲染器：按 blockKind 在 Registry 中找 BlockSpec，调用 spec.render。
 *
 *   - blockKind 必须是已注册的 BlockSpec.kind（系统内置或用户扩展均可）。
 *   - 未注册：渲染一个虚线边框占位，避免抛错中断整条对话。
 */
export function ComponentBlock({ block }: { block: ComponentBlockT }) {
  const spec = getBlock(block.blockKind);
  if (!spec) {
    return (
      <div className="my-3 rounded-xl border border-dashed border-foreground/15 bg-card p-4 text-sm text-muted-foreground">
        未注册的组件：
        <code className="ml-1 rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-foreground">
          {block.blockKind}
        </code>
        <div className="mt-1 text-xs">
          在 <code className="font-mono">src/extensions/blocks/</code>{" "}
          下新增同名 BlockSpec 即可启用。
        </div>
      </div>
    );
  }
  // 委托渲染的布局兜底：spec 不可控（内置 pricing-card 是 3 列网格，用户扩展
  // 更随意），载荷里出现长不可断字符串时 grid 轨道会被撑爆——在普通宿主里
  // 溢出叠盖，在 BlockNote 编辑面的 flex 容器里直接顶爆列宽。外层统一给
  // min-w-0 + overflow-x-auto：溢出一律转横向滚动，正常内容不受影响。
  return (
    <div className="w-full min-w-0 overflow-x-auto">
      {spec.render({ payload: block.props })}
    </div>
  );
}
