import {
  Cpu,
  FlaskConical,
  FolderOpen,
  MessagesSquare,
  Package,
  Palette,
  PenLine,
} from "lucide-react";

import { categoryAccentVar, categoryIconKey, type CategoryIconKey } from "@/lib/wiki/style";
import { cn } from "@/lib/utils";

const ICONS: Record<CategoryIconKey, typeof Package> = {
  product: Package,
  tech: Cpu,
  meeting: MessagesSquare,
  design: Palette,
  research: FlaskConical,
  writing: PenLine,
  default: FolderOpen,
};

/**
 * 分类图标 + 分类色的小方块。
 *
 * 分类色与图标都由 key 确定性派生（`lib/wiki/style.ts`），颜色只引用
 * `--chart-*` 变量，不写色值。图标是纯装饰，语义由旁边的分类名/标题承担。
 */
export function CategoryMark({
  categoryKey,
  categoryName,
  className,
  iconClassName,
}: {
  categoryKey: string;
  categoryName: string;
  className?: string;
  /** 图标字号；门户大图标块传 `size-5`。 */
  iconClassName?: string;
}) {
  const accent = categoryAccentVar(categoryKey);
  const Icon = ICONS[categoryIconKey(categoryKey, categoryName)];
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex size-6 shrink-0 items-center justify-center rounded-md",
        className,
      )}
      style={{
        background: `hsl(var(${accent}) / 0.14)`,
        color: `hsl(var(${accent}))`,
      }}
    >
      <Icon className={cn("size-3.5", iconClassName)} />
    </span>
  );
}
