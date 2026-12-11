import { uniqueTokens } from "@/lib/search/tokenize";

/**
 * 关键词高亮（docs/04-知识区与Wiki/知识库左栏与搜索优化方案.md §四 P3）。
 *
 * 只做 React 文本切分：命中词渲染 `<mark>`，其余原样输出，
 * 由 React 正常转义，不使用 `dangerouslySetInnerHTML`。
 */
export function HighlightText({
  text,
  query,
  className,
}: {
  text: string;
  query: string;
  className?: string;
}) {
  if (!text) return null;

  const tokens = [...new Set(uniqueTokens(query))]
    .filter(Boolean)
    .sort((a, b) => b.length - a.length);
  if (tokens.length === 0) return <span className={className}>{text}</span>;

  const pattern = new RegExp(`(${tokens.map(escapeRegExp).join("|")})`, "gi");
  const lowered = new Set(tokens.map((token) => token.toLowerCase()));

  return (
    <span className={className}>
      {text.split(pattern).map((part, index) =>
        lowered.has(part.toLowerCase()) ? (
          <mark
            key={index}
            className="rounded-sm bg-brand/20 px-0.5 text-foreground"
          >
            {part}
          </mark>
        ) : (
          <span key={index}>{part}</span>
        ),
      )}
    </span>
  );
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
