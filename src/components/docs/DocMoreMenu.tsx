"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import {
  Download,
  FileCheck2,
  Loader2,
  MoreHorizontal,
  Pin,
  PinOff,
  Printer,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { usePromoteDoc } from "@/components/docs/DocPromoteButton";

/**
 * 文档页的「⋯」菜单：把低频动作收进一个弹出面板，不再横排堆满页头。
 *
 * 收进来的动作与频率：导出 markdown（下载）/ 置顶（整理）/ 转为正式文档（草稿才有）/
 * 删除（危险）。「回到对话」与「分享」是高频动作，独立成按钮。
 *
 * 转正与资料卡里的按钮共用 `usePromoteDoc`，菜单只是第二个入口。
 *
 * P3 起弹出交互换 Radix DropdownMenu（方向键导航 + 焦点归还），
 * 删除走 AlertDialog 确认（替代 window.confirm），失败反馈走 sonner toast。
 */

const CHIP =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground";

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
   * 外全是 owner 动作：置顶/转正是**个人整理**（§3.2——接收者不落库、
   * 不动别人的整理视图），删除是所有权动作（owner-only，§4.3）。
   */
  isOwner?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<"delete" | "pin" | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const { busy: promoting, promote } = usePromoteDoc(id);

  async function patch(body: Record<string, unknown>): Promise<boolean> {
    const res = await fetch(`/api/documents/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.ok;
  }

  async function run(kind: "pin", action: () => Promise<boolean>) {
    if (busy) return;
    setBusy(kind);
    try {
      const ok = await action();
      if (!ok) throw new Error("操作失败");
      router.refresh();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy("delete");
    try {
      const res = await fetch(`/api/documents/${id}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      // 删除后离开本页：留在原地会看到一份已经不存在的文档
      //（RSC 重新取数得先报 notFound，多一次无谓的往返）。
      router.push("/docs/all");
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "删除失败");
      setBusy(null);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label="更多操作"
            title="更多操作"
            className={CHIP}
          >
            <MoreHorizontal className="size-3.5" />
          </button>
        </DropdownMenuTrigger>

        <DropdownMenuContent className="w-44" align="end">
          <DropdownMenuItem asChild>
            <a
              href={`/api/documents/${id}/export?format=md`}
              download
              title="下载 markdown（与正文逐字相同）"
            >
              <Download className="size-3 shrink-0 text-muted-foreground" />
              导出 markdown
            </a>
          </DropdownMenuItem>

          {/* 打印 / 另存为 PDF（D7）：走浏览器原生打印，打印样式在 globals.css
              的 @media print 里（分页、链接展开、暗色代码面转浅）。 */}
          <DropdownMenuItem
            title="打印或另存为 PDF"
            onSelect={() => window.setTimeout(() => window.print(), 0)}
          >
            <Printer className="size-3 shrink-0 text-muted-foreground" />
            打印 / PDF
          </DropdownMenuItem>

          {isOwner ? (
            <DropdownMenuItem
              disabled={busy !== null}
              onSelect={() => void run("pin", () => patch({ pinned: !pinned }))}
            >
              {busy === "pin" ? (
                <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
              ) : pinned ? (
                <PinOff className="size-3 shrink-0 text-muted-foreground" />
              ) : (
                <Pin className="size-3 shrink-0 text-muted-foreground" />
              )}
              {pinned ? "取消置顶" : "置顶"}
            </DropdownMenuItem>
          ) : null}

          {inbox && isOwner ? (
            <DropdownMenuItem
              disabled={busy !== null || promoting}
              title="把这份草稿转为正式文档（会生成摘要与语义索引）"
              onSelect={() => void promote()}
            >
              {promoting ? (
                <Loader2 className="size-3 shrink-0 animate-spin text-muted-foreground" />
              ) : (
                <FileCheck2 className="size-3 shrink-0 text-muted-foreground" />
              )}
              转为正式文档
            </DropdownMenuItem>
          ) : null}

          {isOwner ? (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                destructive
                disabled={busy !== null}
                title="删除这份文档"
                onSelect={() => setConfirmOpen(true)}
              >
                {busy === "delete" ? (
                  <Loader2 className="size-3 shrink-0 animate-spin" />
                ) : (
                  <Trash2 className="size-3 shrink-0" />
                )}
                删除
              </DropdownMenuItem>
            </>
          ) : null}
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title={`删除文档「${title}」？`}
        description="该操作不可撤销，文档与版本历史都会删除。"
        confirmLabel="删除"
        destructive
        onConfirm={remove}
      />
    </>
  );
}
