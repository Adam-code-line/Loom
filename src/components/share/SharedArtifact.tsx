import type { CSSProperties } from "react";

import { getPreviewTheme } from "@/lib/artifacts/themes";
import type { ArtifactBlockNode } from "@/lib/artifacts/types";
import { ensureExtensions } from "@/lib/extensions/loader";
import { getBlock } from "@/lib/extensions/registry";
import { defaultTheme } from "@/themes/default";

/**
 * 分享页的只读正文（服务端组件）。
 *
 * 这是"分享页 SSR 渲染快照"的落点：在服务器上直接把区块渲染成 HTML，
 * 用户（以及搜索引擎、社交平台的抓取器）拿到的第一份响应里就有完整内容，
 * 不需要先下载 JS 再渲染。代价是不能交互，但分享页本来就是只读的，正合适。
 *
 * 因此这里刻意**不**走 iframe：iframe 是为了在工作台里隔离交互用的，
 * 分享页没有交互需求，套一层 iframe 只会让内容无法被索引、也拖慢首屏。
 *
 * 主题仍然通过 CSS 变量注入，与工作台预览共用同一套语义 Token
 * （lib/artifacts/themes.ts），所以"改主题"在分享页同样生效。
 */
export function SharedArtifact({
  blocks,
  themeId,
}: {
  blocks: ArtifactBlockNode[];
  themeId: string;
}) {
  // 服务端进程里的 Registry 需要显式引导（与 /api 路由同理）。
  ensureExtensions();

  const theme = getPreviewTheme(themeId);
  // CSS 自定义属性在 React 的 style 对象里是合法键，但类型定义没收，
  // 这里用断言把「变量表」原样铺到容器上。
  const themeVars = theme.vars as CSSProperties;

  if (blocks.length === 0) {
    return (
      <div
        className="flex min-h-screen flex-col items-center justify-center gap-2"
        style={{ background: "var(--loom-surface)" }}
      >
        <p className="text-sm" style={{ color: "var(--loom-body)" }}>
          这个工件还没有任何区块
        </p>
      </div>
    );
  }

  return (
    <div style={{ ...themeVars, background: "var(--loom-surface)" }}>
      {blocks.map((node) => {
        const spec = getBlock(node.kind);
        if (!spec) {
          // 快照可能引用了"发布时存在、现在已被删除"的扩展区块。
          // 分享页是给别人看的，报错会很难看，所以退化成一句说明而不是崩掉。
          return (
            <div
              key={node.id}
              className="flex min-h-[120px] flex-col items-center justify-center gap-1 px-6 py-10 text-center"
              style={{ background: "var(--loom-surface-alt)" }}
            >
              <p className="text-sm" style={{ color: "var(--loom-body)" }}>
                这个区块使用的扩展已不可用
              </p>
              <code
                className="font-mono text-xs"
                style={{ color: "var(--loom-body)", opacity: 0.7 }}
              >
                {node.kind}
              </code>
            </div>
          );
        }
        return (
          <div key={node.id}>
            {spec.render({ payload: node.props as never, theme: defaultTheme })}
          </div>
        );
      })}
    </div>
  );
}
