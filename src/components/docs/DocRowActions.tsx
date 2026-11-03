"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pin, PinOff } from "lucide-react";

export interface FolderOption {
  id: string;
  name: string;
  depth: number;
}

/**
 * 列表行上的两个整理动作：置顶、移动到目录。
 *
 * 为什么在行上而不是只在阅读页：整理一批文档时，用户是"扫列表"，
 * 每份都点进去再改一次会把翻页变成体力活。
 *
 * 改动后一律 `router.refresh()`（与项目页删除同一套）：列表是 RSC 取的，
 * 本地维护一份副本只会和分页/筛选打架。
 */
export function DocRowActions({
  id,
  pinned,
  folderId,
  folders,
}: {
  id: string;
  pinned: boolean;
  folderId?: string;
  folders: FolderOption[];
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function patch(body: Record<string, unknown>) {
    if (busy) return;
    setBusy(true);
    try {
      await fetch(`/api/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex shrink-0 items-center gap-1 opacity-0 transition group-hover/row:opacity-100 focus-within:opacity-100">
      <button
        type="button"
        disabled={busy}
        title={pinned ? "取消置顶" : "置顶"}
        onClick={() => void patch({ pinned: !pinned })}
        className={`rounded p-1 transition hover:bg-muted/60 ${
          pinned ? "text-brand" : "text-muted-foreground hover:text-foreground"
        }`}
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : pinned ? (
          <PinOff className="size-3" />
        ) : (
          <Pin className="size-3" />
        )}
      </button>

      {/* 原生 select：目录是低频操作，不值得为它写一个弹层。
          "移动到…"的价值在于不用进文档页，而不是长得好看。 */}
      <select
        value={folderId ?? "__none"}
        disabled={busy}
        title="移动到目录"
        onChange={(event) => void patch({ folderId: event.target.value || null })}
        className="max-w-24 cursor-pointer rounded border border-foreground/12 bg-card px-1 py-0.5 text-[10px] text-muted-foreground outline-none transition hover:text-foreground"
      >
        {/* 占位项不能和"根目录"共用空值：否则没进目录的文档显示成"移动到…"，
            用户会以为它不在任何目录里。 */}
        <option value="__none" disabled>
          移动到…
        </option>
        <option value="">根目录</option>
        {folders.map((folder) => (
          <option key={folder.id} value={folder.id}>
            {"　".repeat(folder.depth)}
            {folder.name}
          </option>
        ))}
      </select>
    </div>
  );
}

/** 阅读页标题旁的置顶开关（行上的那个只管列表，页内也要能改）。 */
export function PinToggle({ id, pinned }: { id: string; pinned: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function toggle() {
    if (busy) return;
    setBusy(true);
    try {
      await fetch(`/api/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pinned: !pinned }),
      });
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void toggle()}
      disabled={busy}
      title={pinned ? "取消置顶" : "置顶"}
      className={`inline-flex items-center gap-1 rounded-md border px-2 py-1 text-[11px] font-medium transition ${
        pinned
          ? "border-brand/40 bg-brand/10 text-brand"
          : "border-foreground/12 bg-card text-muted-foreground shadow-panel hover:border-foreground/25 hover:text-foreground"
      }`}
    >
      {busy ? <Loader2 className="size-3 animate-spin" /> : <Pin className="size-3" />}
      {pinned ? "已置顶" : "置顶"}
    </button>
  );
}
