import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowLeft } from "lucide-react";

import { BackButton } from "@/components/layout/BackButton";
import { RailMenuButton } from "@/components/layout/RailMenuButton";

/**
 * 应用页统一头部：左槽（移动端左轨入口 + 返回键 + 标题 + 附加信息）
 * + 右槽（页面动作）。用户区已收进左轨底部（P4 织机壳），头部不再
 * 重复挂账号入口。
 *
 * 收编范围：/today、/docs、/docs/[id]、/docs/seed、/docs/graph、
 * /settings、/settings/extensions、/tasks/[id]。对话页头部嵌在 ChatPanel
 * 里且左槽要显示保存状态、右槽有模型切换器，形态差异大——单独维护
 * （同样挂了 RailMenuButton）；首页 landing 头部同理。
 *
 * 品牌 Logo 只在左轨常驻，页头不再重复，避免与左轨抢视觉焦点。
 */
export function AppHeader({
  back,
  title,
  titleExtra,
  actions,
  maxWidth = "max-w-6xl",
}: {
  /**
   * 返回键（左端 size-7 圆角方块）；不传不渲染。
   * - 默认固定档：`<Link href>`——适用于**有唯一父级**的页面（阅读页 → 列表）；
   * - `history: true` 历史回退档：退到真实来路（无唯一父级的页面，如设置页
   *   可能从对话/文档任意页经用户菜单进入），外链直落时回落到 href。
   */
  back?: { href: string; title: string; history?: boolean };
  /** 左槽标题（truncate，长标题不挤掉右槽）。 */
  title: ReactNode;
  /** 标题旁的附加信息（计数、草稿/置顶徽章等），不受 truncate 影响。 */
  titleExtra?: ReactNode;
  /** 右槽动作区（搜索表单 / 按钮组 / 铃铛）。 */
  actions?: ReactNode;
  /** 容器宽度：列表页 max-w-6xl，设置页窄一档。 */
  maxWidth?: string;
}) {
  return (
    <header className="bar-surface sticky top-0 z-30 border-b border-foreground/[0.08] print:hidden">
      {/* pr-16：给右上角固定通知铃铛（fixed right-6 + size-8 ≈ 占右缘 56px）让出空间，
          避免窄屏下右槽动作被铃铛遮挡/拦截点击。宽屏下 header 居中不触右缘，此留白无害。 */}
      <div className={`mx-auto flex h-14 ${maxWidth} items-center justify-between gap-3 px-4 pr-16`}>
        <div className="flex min-w-0 items-center gap-3">
          <RailMenuButton />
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
          <span className="truncate text-sm font-medium text-foreground">{title}</span>
          {titleExtra}
        </div>

        <div className="flex items-center gap-2">{actions}</div>
      </div>
    </header>
  );
}
