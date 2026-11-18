"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Check, Pencil, X } from "lucide-react";

/**
 * 文档标题：点一下改名。
 *
 * P0 里文档正文是只读的，但**标题必须能改**——它由回答的首行自动推断，
 * 推断错了（"好的，我帮你…"这种开场白）却改不了，这份文档就废了。
 * 所以这是 P0 唯一开放的写入口，走的是 PATCH /api/documents/[id]。
 *
 * 保存成功后 `router.refresh()` 让 RSC 重新取数（与项目页删除按钮同一套），
 * 不维护本地副本——文档的正文、块数、更新时间都来自服务端那一份。
 */
export function DocTitle({
  id,
  title,
  readOnly = false,
}: {
  id: string;
  title: string;
  /** 只读（团队协作 P0 收敛）：view/comment 接收者改名会撞 PATCH 的 edit 闸，铅笔不渲染。 */
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState(title);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function cancel() {
    setValue(title);
    setError(null);
    setEditing(false);
  }

  async function save() {
    const next = value.trim();
    // 没改 / 改空：都不发请求。空标题服务端也会拒，这里先挡一层避免一次往返。
    if (!next || next === title) return cancel();

    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      setEditing(false);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "改名失败");
    } finally {
      setSaving(false);
    }
  }

  if (!editing) {
    return (
      <div className="group/title flex items-start gap-2">
        <h1 className="min-w-0 text-2xl font-semibold tracking-tight text-foreground">
          {title}
        </h1>
        {!readOnly ? (
          <button
            type="button"
            onClick={() => setEditing(true)}
            title="改标题"
            className="mt-1.5 shrink-0 rounded-md p-1 text-muted-foreground opacity-0 transition hover:bg-muted/60 hover:text-foreground focus-visible:opacity-100 group-hover/title:opacity-100"
          >
            <Pencil className="size-3.5" />
          </button>
        ) : null}
      </div>
    );
  }

  return (
    <div className="space-y-1">
      <div className="flex items-center gap-2">
        <input
          autoFocus
          value={value}
          disabled={saving}
          onChange={(e) => setValue(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") void save();
            if (e.key === "Escape") cancel();
          }}
          className="min-w-0 flex-1 rounded-lg border border-foreground/12 bg-background/60 px-2 py-1 text-xl font-semibold tracking-tight text-foreground outline-none transition focus:border-primary/60"
        />
        <button
          type="button"
          onClick={() => void save()}
          disabled={saving}
          title="保存标题"
          className="inline-flex shrink-0 items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 disabled:cursor-wait disabled:opacity-50"
        >
          <Check className="size-3" />
          {saving ? "保存中…" : "保存"}
        </button>
        <button
          type="button"
          onClick={cancel}
          disabled={saving}
          title="取消"
          className="inline-flex shrink-0 items-center gap-1 rounded-md px-2 py-1 text-xs text-muted-foreground transition hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </div>
      {error ? <p className="text-[11px] text-destructive">{error}</p> : null}
    </div>
  );
}
