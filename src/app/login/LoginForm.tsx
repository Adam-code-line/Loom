"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";

import { authClient } from "@/lib/auth-client";

/**
 * 魔法链接登录表单。?next=/docs 支持登录后跳回来源页
 * （middleware 重定向时会把原路径带过来）。
 */
export function LoginForm() {
  const params = useSearchParams();
  const next = params.get("next") || "/";

  const [email, setEmail] = useState("");
  const [phase, setPhase] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!email.trim() || phase === "sending") return;
    setPhase("sending");
    setError(null);
    const { error: err } = await authClient.signIn.magicLink({
      email: email.trim(),
      callbackURL: next,
    });
    if (err) {
      setError(err.message ?? "发送失败，请稍后再试");
      setPhase("idle");
      return;
    }
    setPhase("sent");
  }

  return (
    <div className="w-full max-w-sm rounded-2xl border border-foreground/[0.08] bg-card p-8 shadow-sm">
      <h1 className="text-lg font-semibold text-foreground">登录 Loom</h1>
      <p className="mt-1.5 text-sm text-muted-foreground">
        输入邮箱，我们会发一个免密登录链接给你。
      </p>

      {phase === "sent" ? (
        <div className="mt-6 rounded-lg border border-brand/20 bg-brand/5 p-4 text-sm leading-relaxed text-foreground">
          <p className="font-medium">链接已发送到 {email}</p>
          <p className="mt-1 text-muted-foreground">
            去邮箱点链接完成登录（15 分钟内有效）。
            <span className="mt-1 block">
              本地开发没配发信服务？链接在服务端终端日志里（搜 [loom][auth]）。
            </span>
          </p>
        </div>
      ) : (
        <form onSubmit={submit} className="mt-6 flex flex-col gap-3">
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@example.com"
            className="h-10 rounded-lg border border-foreground/15 bg-background px-3 text-sm text-foreground outline-none transition focus:border-brand"
          />
          {error && <p className="text-xs text-red-500">{error}</p>}
          <button
            type="submit"
            disabled={phase === "sending"}
            className="h-10 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground transition hover:opacity-90 disabled:opacity-50"
          >
            {phase === "sending" ? "发送中…" : "发送登录链接"}
          </button>
        </form>
      )}
    </div>
  );
}
