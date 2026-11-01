"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ComponentPropsWithoutRef } from "react";

import { CodeBlock, codeLanguage } from "@/components/render/CodeBlock";

/**
 * 对话流里的 Markdown 渲染器。
 *
 *   - 基于 `react-markdown`（AST 驱动）+ `remark-gfm`（GFM 语法）。
 *   - 自写 parser 覆盖语法有限（无表格、删除线、任务列表、自动链接、代码高亮），
 *     而 AST 输出天然适配 Milestone 4 的 BlockSpec（每个 HTML 元素都能映射成 Block）。
 *   - 安全：react-markdown 默认不渲染原始 HTML（HTML 在文本里会被转义），无需
 *     配 rehype-raw，因此不存在 XSS 注入风险。
 *   - 自定义 components 把"行内代码 / 代码块 / 链接 / 标题"等元素落到 Tailwind 类名，
 *     保持主题色克制：仅链接 hover 用主题色，其它文本一律黑/灰。
 *   - 流式文本下，react-markdown 走 unified 完整 parse，成本可控（每帧 100ms 内
 *     完成）；但对超长 delta 仍做防御性跳过：长度 > 8000 字符时只渲染"已接收 N 字"，
 *     避免每帧都跑完整解析。
 */

// Markdown 块的 props 类型（react-markdown 把 HTML 元素 props 直接传过来）。
type MdProps = ComponentPropsWithoutRef<"div">;

const H_SIZES: Record<number, string> = {
  1: "text-2xl",
  2: "text-xl",
  3: "text-lg",
  4: "text-base",
  5: "text-sm",
  6: "text-xs",
};

/** 长度阈值：超过该长度的 delta 暂不渲染，避免每帧重复解析整个消息体。 */
const RENDER_BUDGET = 8000;

export function Markdown({ source }: { source: string }) {
  if (!source) return null;
  if (source.length > RENDER_BUDGET) {
    // 流式中累积到一定长度后再渲染：前端用户体验是"先生成脚手架 + 后续展开"。
    return (
      <p className="my-2 text-xs text-muted-foreground">
        正在展开 {source.length.toLocaleString()} 字…
      </p>
    );
  }

  return (
    <div className="markdown-body space-y-3 text-sm leading-relaxed text-foreground">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        components={{
          // 标题：H1–H6 一律黑字 + 主题克制（无主题色）。
          h1: ({ node, ...props }) => (
            <h1
              {...props}
              className="mt-5 mb-2 text-2xl font-semibold tracking-tight text-foreground first:mt-0"
            />
          ),
          h2: ({ node, ...props }) => (
            <h2
              {...props}
              className="mt-5 mb-2 text-xl font-semibold tracking-tight text-foreground first:mt-0"
            />
          ),
          h3: ({ node, ...props }) => (
            <h3
              {...props}
              className="mt-4 mb-2 text-lg font-semibold tracking-tight text-foreground first:mt-0"
            />
          ),
          h4: ({ node, ...props }) => (
            <h4
              {...props}
              className={`mt-4 mb-1 ${H_SIZES[4]} font-semibold text-foreground first:mt-0`}
            />
          ),
          h5: ({ node, ...props }) => (
            <h5
              {...props}
              className={`mt-3 mb-1 ${H_SIZES[5]} font-semibold text-foreground first:mt-0`}
            />
          ),
          h6: ({ node, ...props }) => (
            <h6
              {...props}
              className={`mt-3 mb-1 ${H_SIZES[6]} font-semibold text-foreground first:mt-0`}
            />
          ),
          // 段落：行高宽松 + 段距。
          p: ({ node, ...props }) => (
            <p
              {...props}
              className="leading-relaxed text-foreground first:mt-0 last:mb-0"
            />
          ),
          // 行内代码：浅灰底 + 等宽字体，主题色不放这里。
          code: ({ inline, className, children, ...props }: {
            inline?: boolean;
            className?: string;
            children?: React.ReactNode;
          } & MdProps) => {
            if (inline) {
              return (
                <code
                  {...props}
                  className="rounded bg-foreground/[0.06] px-1.5 py-0.5 font-mono text-[0.9em] text-foreground"
                >
                  {children}
                </code>
              );
            }
            // 块级 code 在 pre 内由 pre 接管样式，这里只透传 className（语言提示）。
            return (
              <code {...props} className={`font-mono ${className ?? ""}`}>
                {children}
              </code>
            );
          },
          // 代码块：交给 CodeBlock —— 带语言标签、复制、下载。
          // （原来只有一个光秃秃的 pre：既看不出语言，也拿不走代码。）
          pre: ({ node, children }) => (
            <CodeBlock language={codeLanguage(children)}>{children}</CodeBlock>
          ),
          // 链接：黑色下划线，hover 才用主题色——克制使用。
          a: ({ node, ...props }) => (
            <a
              {...props}
              target="_blank"
              rel="noreferrer"
              className="text-foreground underline underline-offset-2 hover:text-primary"
            />
          ),
          // 列表：保留默认项目符号 + 中性色。
          ul: ({ node, ...props }) => (
            <ul
              {...props}
              className="my-3 list-disc space-y-1 pl-6 marker:text-muted-foreground"
            />
          ),
          ol: ({ node, ...props }) => (
            <ol
              {...props}
              className="my-3 list-decimal space-y-1 pl-6 marker:text-muted-foreground"
            />
          ),
          li: ({ node, ...props }) => <li {...props} className="my-1" />,
          // 引用：左边细线 + 斜体 + 中性灰。
          blockquote: ({ node, ...props }) => (
            <blockquote
              {...props}
              className="my-4 border-l-2 border-foreground/20 pl-4 italic text-muted-foreground"
            />
          ),
          // 水平线：边框色走 token，主题色不放这里。
          hr: ({ node, ...props }) => (
            <hr {...props} className="my-6 border-border" />
          ),
          // 表格（GFM）：白底细边框 + 中性头部。
          table: ({ node, ...props }) => (
            <div className="my-4 overflow-x-auto rounded-xl border border-foreground/10">
              <table
                {...props}
                className="w-full border-collapse text-sm text-foreground"
              />
            </div>
          ),
          thead: ({ node, ...props }) => (
            <thead
              {...props}
              className="bg-foreground/[0.03] text-left text-xs uppercase tracking-wider text-muted-foreground"
            />
          ),
          th: ({ node, ...props }) => (
            <th
              {...props}
              className="border-b border-foreground/10 px-3 py-2 font-medium"
            />
          ),
          td: ({ node, ...props }) => (
            <td {...props} className="border-b border-foreground/10 px-3 py-2" />
          ),
          // 删除线（GFM）：灰字。
          del: ({ node, ...props }) => (
            <del {...props} className="text-muted-foreground line-through" />
          ),
          // 任务列表（GFM）：复选框已禁用（只读），保留视觉反馈。
          input: ({ node, ...props }) => (
            <input
              {...props}
              type="checkbox"
              disabled
              className="mr-2 size-3.5 cursor-not-allowed align-middle accent-primary"
            />
          ),
          // 强调。
          strong: ({ node, ...props }) => (
            <strong {...props} className="font-semibold text-foreground" />
          ),
          em: ({ node, ...props }) => <em {...props} className="italic" />,
        }}
      >
        {source}
      </ReactMarkdown>
    </div>
  );
}