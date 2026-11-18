"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2, Plus, X } from "lucide-react";

/**
 * 文档标签（阅读页标题下方）。
 *
 * 存储形态是 JSON 字符串（`schema.prisma` 开头约束 #2：不用数据库专有类型），
 * 所以这里只有一条规则：**写入前统一小写、去重、去掉 `#`**。
 * 读侧不做任何"聪明"的归一化——写坏的旧数据应该看得见，而不是被悄悄改掉。
 *
 * 筛选走 `/docs?tag=`，SQL 侧用 `tags contains "\"tag\""`（带引号，
 * 否则 `a` 会命中 `ab`）。这一层由列表页负责，这里只管改标签。
 */
/**
 * `readOnly`（团队协作 P0 收敛）：标签属于 owner 的个人整理体系（§3.2），
 * view/comment 接收者不渲染增删控件，徽章退化为纯展示。
 */
export function TagEditor({
  id,
  tags,
  readOnly = false,
}: {
  id: string;
  tags: string[];
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [adding, setAdding] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function write(next: string[]) {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ tags: next }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "标签保存失败");
    } finally {
      setBusy(false);
    }
  }

  function commit() {
    const tag = value.trim().replace(/^#/, "").toLowerCase();
    setValue("");
    setAdding(false);
    if (!tag) return;
    if (tags.includes(tag)) return;
    void write([...tags, tag].slice(0, 12));
  }

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {tags.map((tag) => (
        <span
          key={tag}
          className="group/tag inline-flex items-center gap-1 rounded border border-foreground/12 bg-muted/40 px-1.5 py-0.5 text-[10px] text-muted-foreground"
        >
          <a href={`/docs?tag=${encodeURIComponent(tag)}`} className="hover:text-foreground">
            #{tag}
          </a>
          {!readOnly ? (
            <button
              type="button"
              disabled={busy}
              title="移除标签"
              onClick={() => void write(tags.filter((item) => item !== tag))}
              className="opacity-0 transition hover:text-destructive group-hover/tag:opacity-100"
            >
              <X className="size-2.5" />
            </button>
          ) : null}
        </span>
      ))}

      {readOnly ? null : adding ? (
        <span className="inline-flex items-center gap-1 rounded border border-foreground/12 bg-card px-1.5 py-0.5">
          <input
            autoFocus
            value={value}
            disabled={busy}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") commit();
              if (event.key === "Escape") {
                setValue("");
                setAdding(false);
              }
            }}
            onBlur={commit}
            placeholder="标签"
            className="w-16 bg-transparent text-[10px] text-foreground outline-none placeholder:text-muted-foreground"
          />
        </span>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="inline-flex items-center gap-0.5 rounded border border-dashed border-foreground/15 px-1.5 py-0.5 text-[10px] text-muted-foreground transition hover:border-foreground/30 hover:text-foreground"
        >
          {busy ? <Loader2 className="size-2.5 animate-spin" /> : <Plus className="size-2.5" />}
          标签
        </button>
      )}

      {error ? (
        <span className="text-[10px] text-destructive" title={error}>
          {error}
        </span>
      ) : null}
    </div>
  );
}
