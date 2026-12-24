"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Loader2, UserRound } from "lucide-react";

/** 新建画像时的初始正文：只给结构提示，内容由用户自己写（人改即冻结，Agent 只读）。 */
const PROFILE_TEMPLATE = [
  "# 我的偏好",
  "",
  "> 这份文档会作为「关于我」的长期资料注入到每一次对话；你自己维护，AI 不会改它。",
  "",
  "## 我是谁",
  "- ",
  "",
  "## 写作与回答偏好",
  "- 结论先行，少客套",
  "",
  "## 常做的项目 / 背景",
  "- ",
].join("\n");

/**
 * 画像文档入口（批 5 A7）：已有画像就打开，没有就建一份再进编辑页。
 *
 * 不做新页面——画像就是普通文档，编辑、版本、导出全部复用 `/docs/[id]`。
 */
export function ProfileDocButton({ existingDocId }: { existingDocId?: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function createAndOpen(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: "我的偏好",
          content: PROFILE_TEMPLATE,
          docKind: "profile",
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | { document?: { id?: string }; error?: string }
        | null;
      if (!res.ok || !data?.document?.id) {
        throw new Error(data?.error ?? "创建画像失败");
      }
      router.push(`/docs/${data.document.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "创建画像失败");
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-1.5">
      <button
        type="button"
        onClick={() => {
          if (existingDocId) router.push(`/docs/${existingDocId}`);
          else void createAndOpen();
        }}
        disabled={busy}
        title={
          existingDocId
            ? "打开我的画像（长期偏好与背景，会注入对话）"
            : "新建「我的画像」：长期偏好与背景，会注入对话"
        }
        className="inline-flex items-center gap-1.5 rounded-lg border border-foreground/12 bg-card px-2.5 py-1.5 text-xs text-foreground transition hover:border-brand/40 disabled:opacity-60"
      >
        {busy ? <Loader2 className="size-3.5 animate-spin" /> : <UserRound className="size-3.5" />}
        我的画像
      </button>
      {error ? (
        <span role="alert" className="text-3xs text-destructive">
          {error}
        </span>
      ) : null}
    </span>
  );
}
