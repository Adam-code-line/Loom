"use client";

import type { PresenceMember } from "@/lib/documents/presence";
import { formatInitials } from "@/lib/format";

/**
 * 在线协作者头像组（C3）：最多 4 个，其余收成 +N。
 * 正在编辑的人用品牌色描边 + 实心点，在线未编辑是绿点——两种状态不靠
 * 颜色本身区分（title 里也写全了），色盲用户也能从提示读到状态。
 */
export function DocPresence({
  members,
  connected,
}: {
  members: PresenceMember[];
  connected: boolean;
}) {
  if (members.length === 0) {
    // 只有自己在线时不占工具条空间；连接状态由 SSE 自动维护，无需提示。
    return null;
  }

  const shown = members.slice(0, 4);
  const editingCount = members.filter((member) => member.editing).length;

  return (
    <div
      className="flex items-center gap-1.5 rounded-md border border-foreground/10 bg-card px-1.5 py-1 shadow-panel"
      title={
        editingCount > 0
          ? `${members.length} 人在线，${editingCount} 人正在编辑`
          : `${members.length} 人在线`
      }
      aria-label={`${members.length} 位协作者在线`}
    >
      <span
        className={`size-1.5 shrink-0 rounded-full ${connected ? "bg-emerald-500" : "bg-muted-foreground/40"}`}
        aria-hidden
      />
      <span className="flex items-center -space-x-1.5">
        {shown.map((member) => (
          <span
            key={member.userId}
            title={`${member.name}${member.editing ? " · 正在编辑" : " · 在线"}`}
            className={`relative flex size-6 items-center justify-center rounded-full border-2 text-3xs font-semibold ${
              member.editing
                ? "border-brand bg-brand/15 text-foreground"
                : "border-card bg-muted text-muted-foreground"
            }`}
          >
            {formatInitials(member.name)}
            <span
              className={`absolute -bottom-0.5 -right-0.5 size-1.5 rounded-full border border-card ${
                member.editing ? "bg-brand" : "bg-emerald-500"
              }`}
              aria-hidden
            />
          </span>
        ))}
      </span>
      {members.length > shown.length ? (
        <span className="text-3xs text-muted-foreground">+{members.length - shown.length}</span>
      ) : null}
    </div>
  );
}
