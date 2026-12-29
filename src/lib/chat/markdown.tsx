"use client";

import { memo } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ComponentPropsWithoutRef } from "react";

import { CodeBlock, codeLanguage } from "@/components/render/CodeBlock";
import { InlineImage } from "@/components/render/InlineImage";
import { isInlineImageDataUrl } from "@/lib/documents/images";
import { withBodyThumbWidth } from "@/lib/media/gallery-shared";
import { findSegmentBoundary } from "@/lib/chat/stream-split";
import { useWikiLinkMap } from "@/components/wiki/WikiLinkProvider";
import { renderWikiLinks } from "@/lib/wiki/wiki-links";

/**
 * 对话流里的 Markdown 渲染器。
 *
 *   - 基于 `react-markdown`（AST 驱动）+ `remark-gfm`（GFM 语法）。
 *   - 安全：react-markdown 默认不渲染原始 HTML，无需 rehype-raw，不存在 XSS。
 *   - 自定义 components 把元素落到 Tailwind 类名，主题色克制
 *     （仅链接 hover 用主题色）。
 *
 * ## 流式期间为什么要"切两段"
 *
 * `react-markdown` 每次拿到新 source 都走一遍完整的 unified 解析
 * （micromark 扫字符 → mdast → hast → React elements）。流式时 source 每帧都在长，
 * 于是这段解析每秒要跑 60 遍，而其中**绝大多数内容是不变的已完成段**。
 *
 * 做法（B 方案）：在最后一个"安全空行"处切成 head / tail——
 *   - head 交给 `memo` 的 `MarkdownHead`：内容不变时 React 直接跳过整棵子树，
 *     连解析都不跑（只有跨过段落边界时才解析一次）；
 *   - tail 做**纯文本**渲染（`whitespace-pre-wrap`），每帧只改一个文本节点。
 *
 * 代价：生成过程中，最后一段里的 `**加粗**`、表格、列表会显示成原文，
 * `done` 之后整体切回完整渲染才变漂亮。这是有意的取舍——流式的观感是
 * "字在长"，不是"排版在跳"。
 *
 * ## 与 RENDER_BUDGET 的关系
 *
 * 8000 字的预算保护现在只在"流式中且找不到安全切点"时生效（比如开头是一大段
 * 没有空行的文字）。定稿后一律完整渲染——旧实现在这里有个 bug：超过 8000 字
 * 的**已定稿**回答会永远显示"正在展开 N 字…"，正文再也出不来。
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

/** 长度阈值：流式且无法切段时，超过该长度就只显示进度，避免每帧全量解析。 */
const RENDER_BUDGET = 8000;

/**
 * 完整渲染一段 markdown。
 *
 * 单独抽出来是为了能包 `memo`：流式期间已完成段的 source 不变，
 * React 比较字符串后直接跳过，整棵子树（含 unified 解析）都不重跑。
 */
function MarkdownBody({ source }: { source: string }) {
  return (
    <div className="markdown-body space-y-3 text-sm leading-relaxed text-foreground">
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        // react-markdown 默认会把 `data:` 协议的 URL 清空（defaultUrlTransform
        // 只放行 http/https/mailto 等）。文档定稿写进来的用户附图正是
        // `data:image/...;base64`，这里只放行白名单里的位图 data URL，
        // 其它协议仍交给官方默认变换——不放松整体安全边界。
        urlTransform={(url) =>
          isInlineImageDataUrl(url) ? url : defaultUrlTransform(url)
        }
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
          // 用户附图（定稿写进 content 的 data URL）：小缩略 + 点击灯箱，
          // 多图并排也不占版面。站内附件图（`/api/attachments/<id>`）在渲染层补
          // `?w=960`（只改 DOM，不改原文）；普通外链图片保持默认渲染，只补基础样式，
          // 不把 AI 写的插图也缩成小图。
          img: ({ node, src, alt, ...props }) => {
            const url = typeof src === "string" ? src : "";
            if (isInlineImageDataUrl(url)) {
              return <InlineImage src={url} alt={alt} />;
            }
            return (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                {...props}
                src={withBodyThumbWidth(url) || src}
                alt={alt}
                loading="lazy"
                decoding="async"
                className="my-2 max-w-full rounded-lg border border-foreground/10"
              />
            );
          },
          // 链接：黑色下划线，hover 才用主题色——克制使用。
          // 双链（P3）：preprocess 把 [[标题]] 转成的 /docs/... 内部链接按
          // chip 样式渲染、本页跳转（理念③：点双链是"涟漪"不是跳出）；
          // ghost（库里还没有那篇）虚线下划线灰字，点击=去文档区搜标题。
          a: ({ node, href, ...props }) => {
            const internal = typeof href === "string" && href.startsWith("/");
            const isGhost = internal && href.startsWith("/docs/all?q=");
            const isWiki = internal && href.startsWith("/docs/") && !isGhost;
            return (
              <a
                {...props}
                href={href}
                target={internal ? undefined : "_blank"}
                rel={internal ? undefined : "noreferrer"}
                className={
                  isWiki
                    ? "rounded-sm bg-primary/10 px-1 py-0.5 text-primary no-underline transition hover:bg-primary/20"
                    : isGhost
                      ? "border-b border-dashed border-muted-foreground/50 text-muted-foreground no-underline transition hover:text-foreground"
                      : "text-foreground underline underline-offset-2 hover:text-primary"
                }
              />
            );
          },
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

/** 已完成段：source 不变就整棵复用。 */
const MarkdownHead = memo(MarkdownBody);

/**
 * 流式尾段：**故意不解析 markdown**。
 *
 * 每帧只改这里的一个文本节点，成本与内容长度无关（浏览器直接换 text）。
 * 用 `whitespace-pre-wrap` 保住换行，让"正在写"的样子接近最终排版。
 */
function StreamingTail({ text }: { text: string }) {
  return (
    <div
      data-stream-tail=""
      className="whitespace-pre-wrap text-sm leading-relaxed text-foreground"
    >
      {text}
    </div>
  );
}

export function Markdown({
  source,
  streaming = false,
}: {
  source: string;
  /** 是否还在生成。true 时启用"已完成段 + 纯文本尾段"的降级渲染。 */
  streaming?: boolean;
}) {
  // 双链预处理（P3）：仅文档阅读视图挂了 WikiLinkProvider 时生效——
  // [[标题]] 换成标准 md 链接交给下面的 react-markdown 管线，围栏/行内代码
  // 原样（词法见 lib/wiki/wiki-links.ts）。无 Provider（对话区）原样跳过。
  // hook 必须在早退之前（React 规则）；无 Provider 时它返回 null，零成本。
  const wikiMap = useWikiLinkMap();
  if (!source) return null;
  if (wikiMap && source.includes("[[")) {
    source = renderWikiLinks(source, (t) => wikiMap[t] ?? null);
  }

  if (streaming) {
    const cut = findSegmentBoundary(source);
    if (cut > 0) {
      return (
        <div className="space-y-3">
          <MarkdownHead source={source.slice(0, cut)} />
          <StreamingTail text={source.slice(cut)} />
        </div>
      );
    }
    // 还没出现任何安全段边界（开头就是一大段 / 未闭合代码块）：
    // 保留预算保护，避免在流式期间一帧一帧地全量解析。
    if (source.length > RENDER_BUDGET) {
      return (
        <p className="my-2 text-xs text-muted-foreground">
          正在展开 {source.length.toLocaleString()} 字…
        </p>
      );
    }
  }

  // 定稿（或短到不值得切）：完整渲染。
  return <MarkdownBody source={source} />;
}
