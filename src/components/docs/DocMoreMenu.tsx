"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  Download,
  FileCheck2,
  Loader2,
  MoreHorizontal,
  Pin,
  PinOff,
  Trash2,
} from "lucide-react";

/**
 * 文档页的「⋯」菜单：把低频动作收进一个弹出面板，不再横排堆满页头。
 *
 * 收进来的动作与频率：导出 markdown（下载）/ 置顶（整理）/ 移出草稿（草稿才有）/
 * 删除（危险）。「回到对话」是高频动作，独立成按钮（页头）；「分享」同理
 * 独立成按钮（DocShare），三个控件同一套按钮样式，弹出交互同 InsertBlockMenu。
 *
 * 弹出交互沿用 InsertBlockMenu 的三个细节：铺满视口的遮罩按钮（不是 document
 * 监听）、Esc 关闭、动作成功后收起菜单。
 */

const CHIP =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground";
const ITEM =
  "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition hover:bg-muted/60";
const ITEM_ICON = "size-3 shrink-0 text-muted-foreground";

export function DocMoreMenu({
  id,
  inbox,
  title,
  pinned,
  isOwner = true,
}: {
  id: string;
  inbox: boolean;
  title: string;
  pinned: boolean;
  /**
   * 是否 owner（团队协作 P0 收敛）。菜单里除「导出 markdown」（view 档可读）
   * 外全是 owner 动作：置顶/移出草稿是**个人整理**（§3.2——接收者不落库、
   * 不动别人的整理视图），删除是所有权动作（owner-only，§4.3）。
   */
  isOwner?: boolean;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"promote" | "delete" | "pin" | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Esc 关闭（与 DocShare / InsertBlockMenu 同一规矩）。
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function patch(body: Record<string, unknown>): Promise<boolean> {
    const res = await fetch(`/api/documents/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.ok;
  }

  async function run(kind: "promote" | "pin", action: () => Promise<boolean>) {
    if (busy) return;
    setBusy(kind);
    setError(null);
    try {
      const ok = await action();
      if (!ok) throw new Error("操作失败");
      setOpen(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!window.confirm(`删除文档「${title}」？该操作不可撤销。`)) return;
    setBusy("delete");
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      // 删除后离开本页：留在原地会看到一份已经不存在的文档
      //（RSC 重新取数得先报 notFound，多一次无谓的往返）。
      router.push("/docs");
    } catch (e) {
      setError(e instanceof Error ? e.message : "删除失败");
      setBusy(null);
    }
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label="更多操作"
        title="更多操作"
        className={CHIP}
      >
        <MoreHorizontal className="size-3.5" />
      </button>

      {open ? (
        <>
          <button
            type="button"
            aria-label="关闭菜单"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div
            role="menu"
            className="absolute right-0 top-full z-20 mt-1 w-44 space-y-0.5 rounded-lg border border-foreground/12 bg-card p-1 shadow-panel-lg"
          >
            {error ? (
              <div className="max-w-40 truncate px-2.5 py-1 text-[11px] text-destructive" title={error}>
                {error}
              </div>
            ) : null}

            <a
              role="menuitem"
              href={`/api/documents/${id}/export?format=md`}
              download
              onClick={() => setOpen(false)}
              className={`${ITEM} text-foreground`}
              title="下载 markdown（与正文逐字相同）"
            >
              <Download className={ITEM_ICON} />
              导出 markdown
            </a>

            {isOwner ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => void run("pin", () => patch({ pinned: !pinned }))}
                disabled={busy !== null}
                className={`${ITEM} text-foreground disabled:cursor-wait disabled:opacity-50`}
              >
                {busy === "pin" ? (
                  <Loader2 className={`${ITEM_ICON} animate-spin`} />
                ) : pinned ? (
                  <PinOff className={ITEM_ICON} />
                ) : (
                  <Pin className={ITEM_ICON} />
                )}
                {pinned ? "取消置顶" : "置顶"}
              </button>
            ) : null}

            {inbox && isOwner ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => void run("promote", () => patch({ inbox: false }))}
                disabled={busy !== null}
                title="把这份草稿移到文档主列表"
                className={`${ITEM} text-foreground disabled:cursor-wait disabled:opacity-50`}
              >
                {busy === "promote" ? (
                  <Loader2 className={`${ITEM_ICON} animate-spin`} />
                ) : (
                  <FileCheck2 className={ITEM_ICON} />
                )}
                移出草稿
              </button>
            ) : null}

            {isOwner ? (
              <>
                <div className="my-0.5 border-t border-foreground/[0.08]" aria-hidden />

                <button
                  type="button"
                  role="menuitem"
                  onClick={() => void remove()}
                  disabled={busy !== null}
                  title="删除这份文档"
                  className={`${ITEM} text-destructive hover:bg-destructive/10 disabled:cursor-wait disabled:opacity-50`}
                >
                  {busy === "delete" ? (
                    <Loader2 className="size-3 shrink-0 animate-spin" />
                  ) : (
                    <Trash2 className="size-3 shrink-0" />
                  )}
                  删除
                </button>
              </>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}
