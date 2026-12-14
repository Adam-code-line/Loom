"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";

/**
 * 「重建索引」入口（Wiki 能力补强 P1-1）。
 *
 * 索引页平时由主题页写入点自动维护；这个按钮用于：
 *   - 旧库首次补齐索引页；
 *   - 索引页被人工编辑后冻结，用户在这里显式「恢复自动维护」（force）。
 *
 * 不常驻显眼位置：只放在右栏「维护」卡内，不进顶部工具栏（避免与导入/剪藏同排入口过载）。
 */
export function IndexRebuildButton({ className }: { className?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function rebuild(force: boolean): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/wiki/index/rebuild", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ force }),
      });
      const data = (await res.json()) as { outcome?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? "重建失败");

      if (data.outcome === "frozen" && !force) {
        const ok = window.confirm(
          "索引页被人工编辑过，自动维护已暂停。强制重建会覆盖手工内容，继续吗？",
        );
        if (ok) await rebuild(true);
        return;
      }
      if (data.outcome === "empty") {
        toast.info("还没有主题页，暂不生成索引");
        return;
      }
      if (data.outcome === "error") {
        toast.error("索引重建失败，稍后再试");
        return;
      }
      if (data.outcome === "unchanged") {
        toast.info("索引快照已是最新");
        return;
      }
      toast.success("索引快照已重建");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "重建失败");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void rebuild(false)}
      disabled={busy}
      title="重建《知识库索引》快照（人工编辑过则需确认覆盖）"
      className={cn(
        "inline-flex items-center gap-1 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1.5 text-xs text-foreground transition hover:border-foreground/25 disabled:opacity-50",
        className,
      )}
    >
      <RefreshCw className={cn("size-3.5", busy && "animate-spin")} aria-hidden />
      重建索引快照
    </button>
  );
}
