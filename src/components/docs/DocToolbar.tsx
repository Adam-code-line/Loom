"use client";

import { useState, type ReactNode } from "react";
import { ChevronDown, Code2, Keyboard, ListTree, MessageSquare, Redo2, Undo2 } from "lucide-react";

import { CodeBlockPrefsMenu } from "./CodeBlockPrefsMenu";
import { SaveIndicator, type SaveState } from "./SaveIndicator";

/**
 * 文档编辑工具条（从 DocEditor 抽出，行为不变）。
 *
 * 左边是"加东西"（源码模式，撤销/重做只服务源码路径），右边是"存到哪了"
 * + 评论入口 + 历史版本。评论按钮保留为状态指示与兜底入口；右缘竖向拉手
 * 是主入口（§13.1），两者通过同一个 `commentsOpen` 同步。
 */
export interface DocToolbarProps {
  readOnly: boolean;
  sourceMode: boolean;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onToggleSourceMode: () => void;
  blocksCount: number;
  canViewComments: boolean;
  commentsOpen: boolean;
  /** 当前侧栏 tab（D1）：评论按钮在"右栏开着但停在大纲"时点一下应切回评论。 */
  railTab: "comments" | "outline";
  unresolvedCount: number;
  /** 别人发的、我还没看过的评论数（C2）；面板关闭时优先展示它。 */
  unreadCount: number;
  onToggleComments: () => void;
  /** 大纲入口（D1）：所有可见者都能用（只读也是导航）。 */
  outlineCount: number;
  onToggleOutline: () => void;
  /** 快捷键帮助（D8）：`?` 是隐藏入口，工具条保留一个可发现按钮。 */
  onOpenShortcuts: () => void;
  /** 历史版本抽屉（DocHistoryPanel），由 DocEditor 注入以避免拖动它依赖的数据。 */
  historySlot: ReactNode;
  /** 在线协作者头像（C3），由 DocEditor 注入；无人在线时为 null。 */
  presenceSlot?: ReactNode;
  save: SaveState;
}

export function DocToolbar({
  readOnly,
  sourceMode,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onToggleSourceMode,
  blocksCount,
  canViewComments,
  commentsOpen,
  railTab,
  unresolvedCount,
  unreadCount,
  onToggleComments,
  outlineCount,
  onToggleOutline,
  onOpenShortcuts,
  historySlot,
  presenceSlot,
  save,
}: DocToolbarProps) {
  return (
    <div className="bar-surface sticky top-[var(--doc-sticky-top,3.5rem)] z-30 -mx-1 mb-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-foreground/[0.07] px-2 py-1.5 print:hidden">
      {/* 只读视角没有写入口：插入菜单与源码模式都不出现（历史/保存态保留，
          版本抽屉 view 档可读）。 */}
      {!readOnly ? (
        <div className="flex items-center gap-1.5">
          {/* 撤销/重做（P0）：只服务源码模式路径——BlockNote 主路径的
              Cmd+Z 由它自己的 undo 管（双层撤销会互相打架）。 */}
          {sourceMode ? (
            <>
              <button
                type="button"
                onClick={onUndo}
                disabled={!canUndo}
                title="撤销（Cmd/Ctrl+Z）"
                aria-label="撤销"
                className="inline-flex size-7 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
              >
                <Undo2 className="size-3.5" />
              </button>
              <button
                type="button"
                onClick={onRedo}
                disabled={!canRedo}
                title="重做（Cmd/Ctrl+Shift+Z）"
                aria-label="重做"
                className="inline-flex size-7 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-30"
              >
                <Redo2 className="size-3.5" />
              </button>
            </>
          ) : null}
          {/* BlockNote 主路径不再挂「插入块」：它只能追加到文末、语义重复，
              且它的 appendBlock → content 改写会触发外部同步回环。正文里
              输入 / （中文菜单）在光标位置插入，才是原生且正确的入口。 */}

          {/* 源码模式收进"更多"（方案 §9 拍板：定位是修复出口，
              不与主编辑路径并排抢注意力）。 */}
          <SourceModeMenu
            active={sourceMode}
            onToggle={onToggleSourceMode}
            blocksCount={blocksCount}
          />
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        {/* 大纲入口（D1）：所有可见者都能用；与评论共用右栏的 tab，不新开浮层。 */}
        <button
          type="button"
          onClick={onToggleOutline}
          title="文档大纲"
          aria-expanded={commentsOpen && railTab === "outline"}
          className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition ${
            commentsOpen && railTab === "outline"
              ? "border-brand/50 bg-brand/10 text-foreground"
              : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
          }`}
        >
          <ListTree className="size-3" />
          大纲
          {outlineCount > 0 ? (
            <span className="rounded-full bg-brand/15 px-1.5 text-3xs text-foreground">
              {outlineCount}
            </span>
          ) : null}
        </button>
        {presenceSlot}
        {/* 评论开关：能看文档就能看评论流（view 只读）；「与我共享」接收者
            虽然 readOnly，面板是旁注不是写动作，不撞权限。未解决计数做
            徽标——不点开面板也知道有讨论在进行。 */}
        {canViewComments ? (
          <button
            type="button"
            onClick={onToggleComments}
            title={unreadCount > 0 ? `评论（${unreadCount} 条未读）` : "块级评论"}
            aria-expanded={commentsOpen && railTab === "comments"}
            className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition ${
              commentsOpen && railTab === "comments"
                ? "border-brand/50 bg-brand/10 text-foreground"
                : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
            }`}
          >
            <MessageSquare className="size-3" />
            评论
            {commentsOpen && railTab === "comments" ? (
              unresolvedCount > 0 ? (
                <span className="rounded-full bg-brand/15 px-1.5 text-3xs text-foreground">
                  {unresolvedCount}
                </span>
              ) : null
            ) : unreadCount > 0 ? (
              // 关闭状态下未读优先：它回答"有没有新东西"，未解决数回答
              // "还有多少没处理"，前者才是回到文档的那一眼需要的信号。
              <span className="rounded-full bg-brand px-1.5 text-3xs font-semibold text-brand-foreground">
                {unreadCount > 99 ? "99+" : unreadCount}
              </span>
            ) : unresolvedCount > 0 ? (
              <span className="rounded-full bg-brand/15 px-1.5 text-3xs text-foreground">
                {unresolvedCount}
              </span>
            ) : null}
          </button>
        ) : null}
        {/* 代码块阅读偏好（D4）：只读视角也要能调（行号/换行是读的偏好）。 */}
        <CodeBlockPrefsMenu />
        <button
          type="button"
          onClick={onOpenShortcuts}
          title="键盘快捷键（?）"
          aria-label="键盘快捷键"
          className="inline-flex size-7 items-center justify-center rounded-md border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground"
        >
          <Keyboard className="size-3.5" />
        </button>
        {historySlot}
        {/* 保存态固定槽位：状态在 idle 时也占位，避免按钮行随文案增减跳动。 */}
        <span className="inline-flex min-w-16 justify-end">
          <SaveIndicator {...save} />
        </span>
      </div>
    </div>
  );
}

/**
 * "更多"菜单（P2 §9 拍板）：源码模式收进来，定位是修复出口——
 * 块渲染不出来 / 想看原文时才进，不与主编辑路径并排抢注意力。
 */
function SourceModeMenu({
  active,
  onToggle,
  blocksCount,
}: {
  active: boolean;
  onToggle: () => void;
  blocksCount: number;
}) {
  const [open, setOpen] = useState(false);
  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-2xs font-medium transition ${
          active
            ? "border-foreground/25 bg-foreground/[0.06] text-foreground"
            : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
        }`}
      >
        更多
        <ChevronDown className="size-3" />
      </button>
      {open ? (
        <div
          className="panel-pop absolute left-0 top-8 z-30 w-52 rounded-lg border border-foreground/12 bg-card py-1 shadow-panel-lg"
          onMouseLeave={() => setOpen(false)}
        >
          {/* 块数从工具栏搬来：要看的时刻在这（排查渲染问题时），不必常驻。 */}
          <p className="border-b border-foreground/[0.06] px-3 pb-1.5 pt-0.5 text-3xs text-muted-foreground/70">
            当前 {blocksCount} 块
          </p>
          <button
            type="button"
            onClick={() => {
              onToggle();
              setOpen(false);
            }}
            className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-xs text-muted-foreground transition hover:bg-foreground/[0.04] hover:text-foreground"
          >
            <Code2 className="size-3" />
            {active ? "回到预览" : "源码模式（修复出口）"}
          </button>
          <p className="px-3 pb-1.5 pt-1 text-3xs leading-relaxed text-muted-foreground/70">
            直接改 markdown 原文，围栏渲染不出来时从这里看与修。
          </p>
        </div>
      ) : null}
    </div>
  );
}
