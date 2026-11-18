"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, ChevronDown, Loader2, Trash2, UserPlus, Users } from "lucide-react";

import { authClient } from "@/lib/auth-client";

/**
 * 文档成员/团队共享面板（团队协作方案 §七，P0）。
 *
 * 与旁边的 DocShare（公开只读链接）分工：这个按钮管**授权给具体的人或团队**，
 * 授权即元数据（DocumentShare 行），接收者在「与我共享」视图与检索里看到文档。
 *
 * 交互沿用 DocShare 的模式（遮罩按钮 + Esc 关闭，见其注释）；仅在
 * owner 视角渲染（接收者的授权管理属于 owner，服务端同样强制 404）。
 */

const CHIP =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground";
const FIELD =
  "w-full rounded-md border border-foreground/12 bg-background px-2 py-1 text-xs text-foreground outline-none transition placeholder:text-muted-foreground focus:border-foreground/30";

interface ShareRow {
  id: string;
  subjectType: "user" | "team";
  role: "view" | "comment" | "edit";
  label: string;
}

const ROLE_LABEL: Record<ShareRow["role"], string> = {
  view: "可看",
  comment: "可评论",
  edit: "可编辑",
};

export function DocTeamShare({ id, isOwner }: { id: string; isOwner: boolean }) {
  const [open, setOpen] = useState(false);
  const [rows, setRows] = useState<ShareRow[] | null>(null);
  const [teams, setTeams] = useState<Array<{ id: string; name: string }>>([]);
  const [subjectType, setSubjectType] = useState<"user" | "team">("user");
  const [teamId, setTeamId] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<ShareRow["role"]>("view");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}/shares`);
      const data = (await res.json().catch(() => ({}))) as {
        shares?: ShareRow[];
        error?: string;
      };
      if (!res.ok || !data.shares) throw new Error(data.error ?? `HTTP ${res.status}`);
      setRows(data.shares);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载共享列表失败");
      setRows([]);
    }
  }, [id]);

  // 团队选项走 better-auth 客户端 API（方案 §七：团队管理不自写路由）。
  useEffect(() => {
    if (!open) return;
    void load();
    void (async () => {
      const data = await authClient.organization.list();
      const list = (Array.isArray(data) ? data : (data?.data ?? [])) as Array<{
        id: string;
        name: string;
      }>;
      setTeams(list);
    })();
  }, [open, load]);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  async function grant() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}/shares`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          subjectType,
          ...(subjectType === "team" ? { subjectId: teamId } : { email }),
          role,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(data.error ?? `HTTP ${res.status}`);
      setEmail("");
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "授权失败");
    } finally {
      setBusy(false);
    }
  }

  async function revoke(shareId: string) {
    setError(null);
    try {
      const res = await fetch(`/api/documents/${id}/shares/${shareId}`, { method: "DELETE" });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : "撤销失败");
    }
  }

  if (!isOwner) return null;

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        className={CHIP}
        title="共享给成员或团队"
      >
        <Users className="size-3" />
        协作
        <ChevronDown className={`size-3 opacity-60 transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open ? (
        <>
          {/* 遮罩按钮关闭（与 DocShare 同一老办法，少一个 effect）。 */}
          <button
            type="button"
            aria-label="关闭菜单"
            onClick={() => setOpen(false)}
            className="fixed inset-0 z-10 cursor-default"
          />
          <div className="absolute right-0 top-full z-20 mt-1 w-72 space-y-2 rounded-lg border border-foreground/12 bg-card p-2 shadow-panel-lg">
            {error ? (
              <p className="text-[11px] text-destructive">{error}</p>
            ) : null}

            {/* 已授权列表 */}
            <div className="space-y-1">
              {rows === null ? (
                <p className="flex items-center gap-1 px-1 py-1 text-[11px] text-muted-foreground">
                  <Loader2 className="size-3 animate-spin" />
                  加载中…
                </p>
              ) : rows.length === 0 ? (
                <p className="px-1 py-1 text-[11px] text-muted-foreground">
                  还没有共享给任何人。接收者会在「与我共享」里看到这篇文档。
                </p>
              ) : (
                rows.map((row) => (
                  <div
                    key={row.id}
                    className="flex items-center gap-1.5 rounded-md bg-foreground/[0.03] px-2 py-1"
                  >
                    <span className="min-w-0 flex-1 truncate text-xs text-foreground">
                      {row.subjectType === "team" ? "👥 " : ""}
                      {row.label}
                    </span>
                    <span className="shrink-0 rounded bg-foreground/[0.06] px-1 py-0.5 text-[10px] text-muted-foreground">
                      {ROLE_LABEL[row.role]}
                    </span>
                    <button
                      type="button"
                      onClick={() => void revoke(row.id)}
                      title="撤销共享（立即生效）"
                      className="shrink-0 cursor-pointer rounded p-0.5 text-muted-foreground transition hover:text-destructive"
                    >
                      <Trash2 className="size-3" />
                    </button>
                  </div>
                ))
              )}
            </div>

            {/* 授予表单 */}
            <div className="space-y-1.5 border-t border-foreground/10 pt-2">
              <div className="flex items-center gap-1.5">
                <select
                  value={subjectType}
                  onChange={(e) => setSubjectType(e.target.value as "user" | "team")}
                  className="w-24 shrink-0 rounded-md border border-foreground/12 bg-background px-1.5 py-1 text-xs text-foreground outline-none"
                >
                  <option value="user">成员</option>
                  <option value="team">团队</option>
                </select>
                {subjectType === "team" ? (
                  teams.length === 0 ? (
                    <p className="min-w-0 flex-1 text-[11px] text-muted-foreground">
                      你还没有加入任何团队
                    </p>
                  ) : (
                    <select
                      value={teamId}
                      onChange={(e) => setTeamId(e.target.value)}
                      className={FIELD}
                    >
                      <option value="">选择团队…</option>
                      {teams.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  )
                ) : (
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    placeholder="对方邮箱（需已注册）"
                    className={FIELD}
                  />
                )}
                <select
                  value={role}
                  onChange={(e) => setRole(e.target.value as ShareRow["role"])}
                  className="w-20 shrink-0 rounded-md border border-foreground/12 bg-background px-1.5 py-1 text-xs text-foreground outline-none"
                >
                  <option value="view">可看</option>
                  <option value="comment">可评论</option>
                  <option value="edit">可编辑</option>
                </select>
              </div>
              <button
                type="button"
                onClick={() => void grant()}
                disabled={busy || (subjectType === "team" && !teamId) || (subjectType === "user" && !email.trim())}
                className="inline-flex w-full cursor-pointer items-center justify-center gap-1 rounded-md bg-foreground px-2 py-1 text-xs font-medium text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy ? (
                  <Loader2 className="size-3 animate-spin" />
                ) : (
                  <UserPlus className="size-3" />
                )}
                授予
                {role !== "view" ? <Check className="size-3" /> : null}
              </button>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
