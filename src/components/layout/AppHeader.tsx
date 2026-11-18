import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

import { BackButton } from "@/components/layout/BackButton";
import { LogoMark } from "@/components/brand/Logo";
import { HeaderUserArea } from "@/components/auth/HeaderUserArea";

/**
 * 应用页统一头部（块个性化定制方案 §12.2）：左槽（返回键 + 标题 + 附加
 * 信息）+ 右槽（页面动作 + **固定**的用户区）。偏好中心要在所有页面加入口
 * （下 pills、铃铛、主题都归右槽），所以壳子先收编，各页只写内容。
 *
 * 收编范围：/docs、/docs/[id]、/settings（期②）。对话页头部嵌在 ChatPanel
 * 里且左槽要显示保存状态、右槽有模型切换器，形态差异大——留到需要时再收，
 * 不为抽而抽；首页 landing 头部同理（nav + CTA）。
 */
export function AppHeader({
  back,
  logo = false,
  title,
  titleExtra,
  actions,
  maxWidth = "max-w-6xl",
}: {
  /**
   * 返回键（左端 size-7 圆角方块）；不传不渲染。
   * - 默认固定档：`<Link href>`——适用于**有唯一父级**的页面（阅读页 → 列表）；
   * - `history: true` 历史回退档：退到真实来路（无唯一父级的页面，如设置页
   *   可能从对话/文档/工件任意页经用户菜单进入），外链直落时回落到 href。
   */
  back?: { href: string; title: string; history?: boolean };
  /** 标题前放 LogoMark（列表页用，阅读页不放）。 */
  logo?: boolean;
  /** 左槽标题（truncate，长标题不挤掉右槽）。 */
  title: ReactNode;
  /** 标题旁的附加信息（计数、草稿/置顶徽章等），不受 truncate 影响。 */
  titleExtra?: ReactNode;
  /** 右槽动作区（搜索表单 / 按钮组 / 铃铛）；用户区固定在其右端。 */
  actions?: ReactNode;
  /** 容器宽度：列表页 max-w-6xl，设置页窄一档。 */
  maxWidth?: string;
}) {
  return (
    <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08] print:hidden">
      <div className={`mx-auto flex h-14 ${maxWidth} items-center justify-between gap-3 px-4`}>
        <div className="flex min-w-0 items-center gap-3">
          {back ? (
            back.history ? (
              <BackButton fallbackHref={back.href} title={back.title} />
            ) : (
              <Link
                href={back.href}
                className="inline-flex size-7 shrink-0 items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground transition hover:text-foreground"
                title={back.title}
              >
                <ArrowLeft className="size-3.5" />
              </Link>
            )
          ) : null}
          {logo ? <LogoMark size={24} /> : null}
          <span className="truncate text-sm font-medium text-foreground">{title}</span>
          {titleExtra}
        </div>

        <div className="flex items-center gap-2">
          {actions}
          <HeaderUserArea />
        </div>
      </div>
    </header>
  );
}
