import { categoryAccentVar } from "@/lib/wiki/style";
import { cn } from "@/lib/utils";

/**
 * 分区首字圆标（索引即分区方案 D3）：首字 + 分类强调色。
 *
 * 图片图标上传后置；颜色只引用 `--chart-*` 变量，不写色值。
 * 纯装饰，语义由旁边的分区名承担。
 */
export function SectionMark({
  sectionKey,
  title,
  className,
}: {
  sectionKey: string;
  title: string;
  className?: string;
}) {
  const accent = categoryAccentVar(sectionKey);
  const char = Array.from(title.trim())[0] ?? "·";
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-5 shrink-0 items-center justify-center rounded-full text-3xs font-medium",
        className,
      )}
      style={{
        background: `hsl(var(${accent}) / 0.14)`,
        color: `hsl(var(${accent}))`,
      }}
    >
      {char}
    </span>
  );
}
