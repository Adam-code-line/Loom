"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Pin, PinOff } from "lucide-react";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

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

      {/* 目录选择：低频操作，触发器做小号字段样式（不用为它写一个弹层；
          Radix Select 只负责"弹层外观与键盘"，值映射见 __none/__root）。 */}
      <Select
        value={folderId ?? "__none"}
        disabled={busy}
        onValueChange={(next) => void patch({ folderId: next === "__root" ? null : next })}
      >
        {/* 占位项不能和"根目录"共用空值：否则没进目录的文档显示成"移动到…"，
            用户会以为它不在任何目录里。Radix 也不允许 Item 用空串 value。 */}
        <SelectTrigger
          title="移动到目录"
          aria-label="移动到目录"
          className="h-6 w-auto max-w-24 gap-0.5 border-0 bg-transparent px-1 py-0.5 text-[10px] text-muted-foreground hover:border-0 hover:text-foreground"
        >
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__none" disabled>
            移动到…
          </SelectItem>
          <SelectItem value="__root">根目录</SelectItem>
          {folders.map((folder) => (
            <SelectItem key={folder.id} value={folder.id}>
              {"　".repeat(folder.depth)}
              {folder.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
