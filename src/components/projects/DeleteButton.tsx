"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Trash2 } from "lucide-react";

/**
 * 通用的"删除并刷新"按钮。
 *
 * 删除是不可逆操作，因此一律先确认（用原生 confirm 而不是自绘弹窗：
 * 这里不值得为一次确认引入一个弹层组件，原生弹窗还自带键盘可达性）。
 *
 * 删除成功后 `router.refresh()` 让服务端组件重新取数，
 * 而不是手动维护一份本地副本——项目页的数据本来就来自 RSC，
 * 让数据源统一比"本地也想维护一致"要可靠得多。
 */
export function DeleteButton({
  url,
  confirmText,
  label = "删除",
  queryKey,
}: {
  url: string;
  confirmText: string;
  label?: string;
  /**
   * 删除成功后要从 Query 缓存里移除的条目。
   *
   * 对话是被缓存的资源：不移除的话，用浏览器后退回到它的页面会命中缓存，
   * 显示一条其实已经不存在的记录。工件不走 Query，就不用传。
   */
  queryKey?: readonly unknown[];
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  async function run() {
    if (busy) return;
    if (!window.confirm(confirmText)) return;
    setBusy(true);
    try {
      const res = await fetch(url, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        // eslint-disable-next-line no-console
        console.error("[loom] 删除失败：", data.error ?? res.status);
        return;
      }
      if (queryKey) queryClient.removeQueries({ queryKey });
      router.refresh();
    } catch (e) {
      // eslint-disable-next-line no-console
      console.error("[loom] 删除失败：", e);
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void run()}
      disabled={busy}
      title={label}
      className="inline-flex cursor-pointer items-center gap-1 rounded-md px-2 py-1 text-[11px] text-muted-foreground transition hover:bg-destructive/10 hover:text-destructive disabled:cursor-wait disabled:opacity-50"
    >
      <Trash2 className="size-3" />
      {busy ? "删除中…" : label}
    </button>
  );
}
