import { parseBlocks } from "@/lib/chat/blocks-parser";
import { ensureExtensions } from "@/lib/extensions/loader";
import { getBlock } from "@/lib/extensions/registry";

/**
 * 分享页里的文档正文（服务端组件）。
 *
 * 与 `SharedArtifact` 同一套做法：在服务器上把块直接渲染成 HTML，
 * 首屏与抓取器都能拿到完整内容。区别是数据源——这里是 markdown 原文，
 * 先 `parseBlocks` 再逐块渲染，而不是读现成的 JSON 块数组。
 *
 * **不包 `BlockContextProvider`**：默认值是 `INERT`（`canAsk` / `canPatch` 全 false），
 * 图表点击、表格追问、表单提交自动降级成纯展示。分享页没有对话也没有编辑权限，
 * 这正是想要的（决策 #5 的同一机制）。
 */
export function SharedDoc({ content }: { content: string }) {
  ensureExtensions();

  const blocks = parseBlocks(content);

  if (blocks.length === 0) {
    return (
      <div className="mx-auto flex min-h-[40vh] max-w-3xl items-center justify-center px-4">
        <p className="text-sm text-muted-foreground">这份文档还没有内容</p>
      </div>
    );
  }

  return (
    <div className="mx-auto max-w-3xl px-4 py-10">
      <div className="space-y-4">
        {blocks.map((block) => {
          const spec = getBlock(block.kind);
          if (!spec) {
            // 快照可能引用了"发布时存在、现在已被删掉"的扩展块。
            // 分享页是给别人看的，退化成一段原文比报错好。
            return (
              <pre
                key={block.id}
                className="overflow-x-auto rounded-lg border border-foreground/10 bg-muted/40 p-3 font-mono text-[11px] text-muted-foreground"
              >
                {block.kind === "markdown" ? "" : `\`\`\`${block.kind}\n（这个区块的渲染器已不可用）\n\`\`\``}
              </pre>
            );
          }
          return (
            <div key={block.id} className="break-inside-avoid">
              {spec.render({ payload: block as never })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
