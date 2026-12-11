"use client";

import { useCallback, useEffect, useState } from "react";
import { Check, Copy, KeyRound, Loader2, Plus, Trash2 } from "lucide-react";

/**
 * 设置页的 MCP 令牌面板（docs/05-对话与Agent/外部使用与集成优化方案.md §3.3.2）。
 *
 * 明文只在创建响应里出现一次：拿到后立刻复制，离开本页就再也取不回。
 * 作用域默认只有 read；只有勾选"允许写入收件箱"才会签发 inbox-write。
 */

interface TokenView {
  id: string;
  name: string;
  prefix: string;
  scopes: string[];
  lastUsedAt: string | null;
  createdAt: string;
}

function formatTime(value: string | null): string {
  if (!value) return "从未使用";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知";
  return date.toLocaleString("zh-CN", { hour12: false });
}

export function McpTokensPanel() {
  const [tokens, setTokens] = useState<TokenView[]>([]);
  const [loading, setLoading] = useState(true);
  const [name, setName] = useState("");
  const [allowWrite, setAllowWrite] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [revealed, setRevealed] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/mcp/tokens", { cache: "no-store" });
      if (!res.ok) throw new Error(`加载失败（HTTP ${res.status}）`);
      const data = (await res.json()) as { tokens: TokenView[] };
      setTokens(data.tokens);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const create = async () => {
    const trimmed = name.trim();
    if (!trimmed || creating) return;
    setCreating(true);
    setError(null);
    try {
      const res = await fetch("/api/mcp/tokens", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: trimmed,
          scopes: allowWrite ? ["read", "inbox-write"] : ["read"],
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { token?: string; tokenRecord?: TokenView; error?: string }
        | null;
      if (!res.ok || !data?.token || !data.tokenRecord) {
        throw new Error(data?.error ?? `创建失败（HTTP ${res.status}）`);
      }
      setRevealed(data.token);
      setCopied(false);
      setName("");
      setAllowWrite(false);
      setTokens((prev) => [data.tokenRecord!, ...prev]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建失败");
    } finally {
      setCreating(false);
    }
  };

  const revoke = async (id: string) => {
    setError(null);
    try {
      const res = await fetch(`/api/mcp/tokens/${id}`, { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        throw new Error(data?.error ?? `撤销失败（HTTP ${res.status}）`);
      }
      setTokens((prev) => prev.filter((token) => token.id !== id));
    } catch (e) {
      setError(e instanceof Error ? e.message : "撤销失败");
    }
  };

  const copy = async () => {
    if (!revealed) return;
    try {
      await navigator.clipboard.writeText(revealed);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("复制失败，请手动选中复制");
    }
  };

  return (
    <div className="space-y-4">
      <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
        <div className="flex items-center gap-3 text-2xs text-muted-foreground">
          <KeyRound className="size-3 text-brand" />
          新建令牌
        </div>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-center">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={40}
            placeholder="用途（例如：Claude Desktop / 飞书机器人）"
            className="min-w-0 flex-1 rounded-lg border border-foreground/12 bg-background/60 px-3 py-2 text-sm text-foreground outline-none transition focus:border-primary/60"
            onKeyDown={(e) => {
              if (e.key === "Enter") void create();
            }}
          />
          <button
            type="button"
            onClick={() => void create()}
            disabled={!name.trim() || creating}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-3.5 py-2 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {creating ? <Loader2 className="size-3.5 animate-spin" /> : <Plus className="size-3.5" />}
            创建
          </button>
        </div>
        <label className="mt-3 flex items-start gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            checked={allowWrite}
            onChange={(e) => setAllowWrite(e.target.checked)}
            className="mt-0.5 size-3.5 accent-primary"
          />
          <span>
            允许写入收件箱（inbox-write）：外部 AI 可调用 <code>save_to_inbox</code> 建草稿。
            还需要服务端设置 <code>LOOM_MCP_WRITE=1</code> 才会真正启用。
          </span>
        </label>

        {revealed ? (
          <div className="mt-3 rounded-lg border border-brand/30 bg-brand/5 p-3">
            <p className="text-xs text-foreground">
              令牌只显示这一次，请立刻复制保存：
            </p>
            <div className="mt-2 flex items-center gap-2">
              <code className="min-w-0 flex-1 truncate rounded bg-background/70 px-2 py-1.5 font-mono text-xs text-foreground">
                {revealed}
              </code>
              <button
                type="button"
                onClick={() => void copy()}
                className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-foreground/12 px-2 py-1.5 text-xs text-foreground transition hover:border-foreground/25"
              >
                {copied ? <Check className="size-3.5 text-brand" /> : <Copy className="size-3.5" />}
                {copied ? "已复制" : "复制"}
              </button>
            </div>
          </div>
        ) : null}

        {error ? <p className="mt-3 text-xs text-destructive">{error}</p> : null}
      </section>

      <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm font-medium text-foreground">已签发的令牌</h2>
          <span className="text-2xs text-muted-foreground">{tokens.length} 个</span>
        </div>
        {loading ? (
          <p className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> 加载中…
          </p>
        ) : tokens.length === 0 ? (
          <p className="mt-3 text-xs text-muted-foreground">还没有令牌。新建一个后，把它填进 MCP 客户端的 Authorization 头。</p>
        ) : (
          <ul className="mt-3 divide-y divide-foreground/[0.06]">
            {tokens.map((token) => (
              <li key={token.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="flex flex-wrap items-center gap-1.5 text-sm text-foreground">
                    {token.name}
                    {token.scopes.map((scope) => (
                      <span
                        key={scope}
                        className={`rounded-full border px-1.5 py-0.5 text-3xs ${
                          scope === "inbox-write"
                            ? "border-brand/40 bg-brand/10 text-brand"
                            : "border-foreground/12 text-muted-foreground"
                        }`}
                      >
                        {scope}
                      </span>
                    ))}
                  </p>
                  <p className="mt-0.5 truncate text-xs text-muted-foreground">
                    <code className="font-mono">{token.prefix}…</code>
                    <span className="mx-1.5">·</span>
                    最近使用：{formatTime(token.lastUsedAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => void revoke(token.id)}
                  title="撤销令牌"
                  className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-foreground/12 px-2 py-1.5 text-xs text-muted-foreground transition hover:border-destructive/50 hover:text-destructive"
                >
                  <Trash2 className="size-3.5" />
                  撤销
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-foreground/[0.08] bg-card/40 p-4">
        <h2 className="text-sm font-medium text-foreground">客户端配置</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          HTTP 端点是 <code className="font-mono">/api/mcp</code>（Streamable HTTP，无状态）。本机客户端也可继续用
          stdio：<code className="font-mono">pnpm mcp:server</code> + <code className="font-mono">LOOM_MCP_USER</code>。
        </p>
        <pre className="mt-3 overflow-x-auto rounded-lg border border-foreground/[0.08] bg-background/60 p-3 text-xs text-muted-foreground">
{`{
  "mcpServers": {
    "loom": {
      "type": "http",
      "url": "https://<你的域名>/api/mcp",
      "headers": { "Authorization": "Bearer <刚创建的令牌>" }
    }
  }
}`}
        </pre>
        <p className="mt-2 text-xs text-muted-foreground">
          接不了 MCP 的系统可以改用 REST：
          <code className="ml-1 font-mono">POST /api/external/context</code>，
          body <code className="font-mono">{"{ query, maxChars? }"}</code>，同样用 Bearer 令牌。
        </p>
      </section>
    </div>
  );
}
