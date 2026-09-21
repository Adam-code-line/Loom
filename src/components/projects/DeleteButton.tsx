"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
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
}: {
  url: string;
  confirmText: string;
  label?: string;
}) {
  const router = useRouter();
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
