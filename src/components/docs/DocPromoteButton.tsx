"use client";

import { useCallback, useState } from "react";
import { useRouter } from "next/navigation";
import { FileCheck2, Loader2 } from "lucide-react";
import { toast } from "sonner";

/**
 * 草稿转正（docs/03-文档系统与协作/草稿转正与可发现性方案.md）。
 *
 * 只有一处实现：`PATCH /api/documents/:id { inbox: false }`。资料卡的按钮与
 * 「⋯」菜单项都走这里——转正会触发语义生成、双链重算与归属判定，那条写路径
 * 在 API 里，任何调用点都不许自己 `fetch` 或直接写库（B5）。
 */
export function usePromoteDoc(docId: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const promote = useCallback(async (): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    try {
      const res = await fetch(`/api/documents/${docId}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ inbox: false }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      toast.success("已转为正式文档");
      router.refresh();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "转正失败，请稍后重试");
      return false;
    } finally {
      setBusy(false);
    }
  }, [busy, docId, router]);

  return { busy, promote };
}

/** 资料卡里的转正主按钮（与菜单项共用上面的 hook）。 */
export function DocPromoteButton({
  docId,
  className = "",
}: {
  docId: string;
  className?: string;
}) {
  const { busy, promote } = usePromoteDoc(docId);
  return (
    <button
      type="button"
      disabled={busy}
      onClick={() => void promote()}
      title="把这份草稿转为正式文档（会生成摘要与语义索引）"
      className={`inline-flex items-center gap-1 rounded-md bg-foreground px-2.5 py-1.5 text-2xs font-medium text-background transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60 ${className}`}
    >
      {busy ? (
        <Loader2 className="size-3 animate-spin" aria-hidden />
      ) : (
        <FileCheck2 className="size-3" aria-hidden />
      )}
      转为正式文档
    </button>
  );
}
