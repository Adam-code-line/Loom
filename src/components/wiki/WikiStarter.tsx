"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { BookMarked, Sparkles } from "lucide-react";

import { formatWikiStatus, WIKI_SEED_PROMPTS } from "@/lib/wiki/seed-prompts";
import type { WikiStats } from "@/lib/wiki/seed-prompts";

/**
 * 智库可感知方案 阶段一：状态行 + 预设指令模板卡。
 *
 * 使命是把"产生"的门槛降到一次点击——对话欢迎区与 /docs 空状态共用：
 *   - 状态行：库里有货时显示"你的智库：N 篇主题页 · M 篇文档"（存在感）；
 *     库空返回 null（formatWikiStatus），这个状态让位给模板卡；
 *   - 模板卡：点一下把预设指令发进对话（onPick 通路 = ChatPanel 的
 *     sendMessage；/docs 没有对话上下文，走 /c/new?q= 链接，ChatPanel
 *     的 initialPrompt 会自动发送——同一条路，两种入口）。
 *
 * 数据 /api/wiki/stats 一次 count 聚合，组件挂载时拉一次就够（不做轮询）；
 * 拉失败静默不渲染状态行（模板卡照常给——感知层的失败不该堵住动作入口）。
 */
export function WikiStarter({
  /** 对话内入口：点击卡片直接发送（EmptyState 传）；不传则渲染成 /c/new 链接。 */
  onPick,
}: {
  onPick?: (prompt: string) => void;
}) {
  const [stats, setStats] = useState<WikiStats | null>(null);

  useEffect(() => {
    let alive = true;
    fetch("/api/wiki/stats")
      .then((res) => (res.ok ? res.json() : null))
      .then((data: WikiStats | null) => {
        if (alive && data) setStats(data);
      })
      .catch(() => {
        // 状态行拿不到就安静让位——模板卡是主入口，统计只是点缀。
      });
    return () => {
      alive = false;
    };
  }, []);

  const statusText = stats ? formatWikiStatus(stats) : null;

  return (
    <div className="mt-8 w-full">
      {statusText ? (
        <p className="mb-3 flex items-center justify-center gap-1.5 text-xs text-muted-foreground">
          <BookMarked className="size-3 text-brand" />
          {statusText}
        </p>
      ) : null}
      <div className="grid w-full grid-cols-1 gap-3 md:grid-cols-2">
        {WIKI_SEED_PROMPTS.map((seed) => {
          const inner = (
            <>
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-foreground">
                <Sparkles className="size-3.5 text-brand" />
                {seed.title}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">
                {seed.description}
              </span>
            </>
          );
          return onPick ? (
            <button
              key={seed.title}
              type="button"
              onClick={() => onPick(seed.prompt)}
              className="rounded-xl border border-foreground/10 bg-card px-4 py-3 text-left shadow-panel transition hover:border-foreground/25 hover:shadow-panel-lg"
            >
              {inner}
            </button>
          ) : (
            <Link
              key={seed.title}
              href={`/c/new?q=${encodeURIComponent(seed.prompt)}`}
              className="rounded-xl border border-foreground/10 bg-card px-4 py-3 text-left shadow-panel transition hover:border-foreground/25 hover:shadow-panel-lg"
            >
              {inner}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
