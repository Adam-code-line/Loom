"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ChevronRight, Folder, FolderOpen, FolderPlus, Loader2, Pencil, Trash2 } from "lucide-react";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";

export interface FolderItem {
  id: string;
  name: string;
  parentId: string | null;
  depth: number;
}

/**
 * 文档目录树（左侧栏）。
 *
 * 交互取舍：**不做拖拽**。拖拽要处理悬停展开、放置区提示、触屏长按，
 * 成本是"移动到…"菜单的三倍，而目录是低频操作——整理一次能用很久。
 *
 * 树是扁平的（`depth` 决定缩进），由服务端算好：客户端再建一次父子关系，
 * 就会有两份"树的形状"，迟早不一致。
 */
export function FolderTree({
  folders,
  counts,
  totals,
  total,
  unfiledCount,
  activeId,
  q,
}: {
  folders: FolderItem[];
  /** 直属文档数。 */
  counts: Record<string, number>;
  /** 含子目录的文档数（删除确认时要说清影响面）。 */
  totals: Record<string, number>;
  /** 全部文档数（不含草稿）。 */
  total: number;
  /** 无文件夹数（folderId 为空的已转正文档）；0 时不显示入口。 */
  unfiledCount: number;
  /** 当前选中的目录 id；"none" = 无文件夹虚拟目录。 */
  activeId?: string;
  /** 当前搜索词：切目录时保留，否则"在结果里换个目录"就得重打一遍。 */
  q?: string;
}) {
  const router = useRouter();
  const [creatingUnder, setCreatingUnder] = useState<string | null | undefined>(undefined);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<FolderItem | null>(null);

  const hrefFor = (folderId?: string) => {
    const params = new URLSearchParams();
    if (folderId) params.set("folder", folderId);
    if (q) params.set("q", q);
    const query = params.toString();
    return query ? `/docs/all?${query}` : "/docs/all";
  };

  async function create() {
    const value = name.trim();
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/folders", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: value, parentId: creatingUnder ?? null }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setName("");
      setCreatingUnder(undefined);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "新建失败");
    } finally {
      setBusy(false);
    }
  }

  async function rename(folder: FolderItem) {
    const next = window.prompt("文件夹名", folder.name);
    if (next === null) return;
    const trimmed = next.trim();
    if (!trimmed || trimmed === folder.name) return;
    const res = await fetch(`/api/folders/${folder.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: trimmed }),
    });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "改名失败");
      return;
    }
    router.refresh();
  }

  async function remove(folder: FolderItem) {
    setPendingDelete(null);
    const res = await fetch(`/api/folders/${folder.id}`, { method: "DELETE" });
    if (!res.ok) {
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "删除失败");
      return;
    }
    router.refresh();
  }

  /** 删除确认的描述：说清影响面（几个子目录、几份文档回根），再强调文档不删。 */
  function deleteDescription(folder: FolderItem): string {
    const docs = totals[folder.id] ?? 0;
    const kids = folders.filter((item) => item.parentId === folder.id).length;
    const detail = [
      kids > 0 ? `${kids} 个子文件夹会一起删除` : "",
      docs > 0 ? `${docs} 份文档移回顶层` : "",
    ]
      .filter(Boolean)
      .join("，");
    return `${detail ? `${detail}。` : ""}文档不会被删除。`;
  }

  return (
    <aside className="text-sm">
      <div className="flex items-center justify-between px-1">
        <span className="text-2xs font-medium uppercase tracking-wide text-muted-foreground">
          文件夹
        </span>
        <button
          type="button"
          onClick={() => {
            setCreatingUnder(null);
            setName("");
          }}
          title="新建文件夹"
          className="rounded p-0.5 text-muted-foreground transition hover:bg-muted/60 hover:text-foreground"
        >
          <FolderPlus className="size-3.5" />
        </button>
      </div>

      <nav className="mt-1.5 space-y-0.5">
        <Link
          href={hrefFor()}
          className={`flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs transition ${
            activeId
              ? "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              : "bg-foreground/[0.06] font-medium text-foreground"
          }`}
        >
          <span className="truncate">全部文档</span>
          <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">{total}</span>
        </Link>

        {/* 无文件夹虚拟目录（参考 Zotero 的 Unfiled Items）：不在任何文件夹里的
            已转正文档，`folder=none` 进共享读模型，不是真实目录。 */}
        {unfiledCount > 0 ? (
          <Link
            href={hrefFor("none")}
            className={`flex items-center justify-between gap-2 rounded-md px-2 py-1 text-xs transition ${
              activeId === "none"
                ? "bg-foreground/[0.06] font-medium text-foreground"
                : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
            }`}
          >
            <span className="flex min-w-0 items-center gap-1">
              <FolderOpen className="size-3 shrink-0 opacity-70" />
              <span className="truncate">无文件夹</span>
            </span>
            <span className="shrink-0 text-3xs tabular-nums text-muted-foreground">{unfiledCount}</span>
          </Link>
        ) : null}

        {folders.map((folder) => (
          <div key={folder.id} className="group/folder relative">
            <Link
              href={hrefFor(folder.id)}
              title={folder.name}
              style={{ paddingLeft: 8 + folder.depth * 12 }}
              className={`flex items-center justify-between gap-2 rounded-md py-1 pr-1 text-xs transition ${
                activeId === folder.id
                  ? "bg-foreground/[0.06] font-medium text-foreground"
                  : "text-muted-foreground hover:bg-muted/50 hover:text-foreground"
              }`}
            >
              <span className="flex min-w-0 items-center gap-1">
                <Folder className="size-3 shrink-0 opacity-70" />
                <span className="truncate">{folder.name}</span>
              </span>
              <span className="shrink-0 text-3xs tabular-nums text-muted-foreground group-hover/folder:hidden">
                {counts[folder.id] ?? 0}
              </span>
              <span className="hidden shrink-0 items-center gap-0.5 group-hover/folder:flex">
                <button
                  type="button"
                  title="改名"
                  onClick={(event) => {
                    event.preventDefault();
                    void rename(folder);
                  }}
                  className="rounded p-0.5 hover:bg-foreground/10 hover:text-foreground"
                >
                  <Pencil className="size-3" />
                </button>
                <button
                  type="button"
                  title="删除文件夹"
                  onClick={(event) => {
                    event.preventDefault();
                    setPendingDelete(folder);
                  }}
                  className="rounded p-0.5 hover:bg-destructive/15 hover:text-destructive"
                >
                  <Trash2 className="size-3" />
                </button>
              </span>
            </Link>
          </div>
        ))}
      </nav>

      {creatingUnder !== undefined ? (
        <div className="mt-2 flex items-center gap-1 rounded-md border border-foreground/12 bg-card p-1">
          <ChevronRight className="size-3 shrink-0 text-muted-foreground" />
          <input
            autoFocus
            value={name}
            disabled={busy}
            onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") void create();
              if (event.key === "Escape") setCreatingUnder(undefined);
            }}
            placeholder={creatingUnder ? "子文件夹名" : "文件夹名"}
            className="w-full rounded bg-transparent px-1 py-0.5 text-xs text-foreground outline-none placeholder:text-muted-foreground"
          />
          {busy ? <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" /> : null}
        </div>
      ) : null}

      {error ? (
        <p className="mt-2 px-1 text-2xs leading-relaxed text-destructive" title={error}>
          {error}
        </p>
      ) : null}

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => {
          if (!next) setPendingDelete(null);
        }}
        title={pendingDelete ? `删除文件夹「${pendingDelete.name}」？` : "删除文件夹？"}
        description={pendingDelete ? deleteDescription(pendingDelete) : undefined}
        confirmLabel="删除"
        destructive
        onConfirm={async () => {
          if (pendingDelete) await remove(pendingDelete);
        }}
      />
    </aside>
  );
}
