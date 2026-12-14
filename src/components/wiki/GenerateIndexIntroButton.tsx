"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Sparkles } from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/utils";

/**
 * 分区简介卡的「生成简介 / 重新生成」入口
 * （docs/04-知识区与Wiki/索引导语自动生成.md）。
 *
 * 服务端写回索引页正文后 `router.refresh()` 重新取 RSC 数据；
 * 冻结（人改过索引页）时父组件不渲染本按钮，改显示停用说明。
 */
export function GenerateIndexIntroButton({
  docId,
  hasIntro,
  className,
}: {
  docId: string;
  hasIntro: boolean;
  className?: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function generate(): Promise<void> {
    setBusy(true);
    try {
      const res = await fetch("/api/wiki/index/intro", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ docId }),
      });
      const data = (await res.json()) as { intro?: string; error?: string };
      if (!res.ok) throw new Error(data.error ?? "生成失败");
      toast.success("分区导语已生成");
      router.refresh();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "生成失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void generate()}
      disabled={busy}
      aria-busy={busy}
      className={cn(
        "inline-flex items-center gap-1 text-2xs text-muted-foreground underline-offset-2 transition hover:text-foreground hover:underline disabled:opacity-50",
        className,
      )}
    >
      <Sparkles className={cn("size-3", busy && "animate-pulse")} aria-hidden />
      {busy ? "生成中…" : hasIntro ? "重新生成" : "生成简介"}
    </button>
  );
}
