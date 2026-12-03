"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AtSign } from "lucide-react";

import {
  applyMentionPick,
  detectMentionQuery,
  type MentionQuery,
} from "@/lib/documents/comment-input";

/**
 * 带 @ 弹选人的评论输入框（§十一-3）。
 *
 * 面板（DocComments）与块旁快捷浮层（QuickCommentPopover）共用——触发检测、
 * 键盘导航、写回光标逻辑只留这一份。@ 候选人只用服务端下发的协作成员
 * （owner + 已授权协作者），"先被邀请进协作"的口径在服务端。
 *
 * 弹层键（↑↓/Enter/Tab/Esc）在内部消化；其余按键透传给 onKeyDown
 * （Ctrl+⏎ 发送、Esc 关浮层由调用方处理）。
 */
export function MentionTextarea({
  value,
  onChange,
  mentionOptions,
  onMentionAdd,
  placeholder,
  rows = 2,
  autoFocus = false,
  onKeyDown,
  className,
}: {
  value: string;
  onChange: (next: string) => void;
  mentionOptions: Array<{ id: string; label: string }>;
  /** 选中候选人后把 id 交给调用方（进提及集合，发表时随评论带上）。 */
  onMentionAdd?: (id: string) => void;
  placeholder?: string;
  rows?: number;
  autoFocus?: boolean;
  onKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  className?: string;
}) {
  const taRef = useRef<HTMLTextAreaElement>(null);
  /** 当前未闭合的 @ 触发词；null = 弹层关闭。 */
  const [hit, setHit] = useState<MentionQuery | null>(null);
  /** 弹层里的键盘高亮行。 */
  const [hi, setHi] = useState(0);

  /** 候选人按触发词过滤（label 不区分大小写包含）。 */
  const candidates = useMemo(() => {
    if (!hit) return [];
    const q = hit.query.toLowerCase();
    return mentionOptions.filter((u) => u.label.toLowerCase().includes(q));
  }, [hit, mentionOptions]);

  useEffect(() => {
    // 过滤结果变化时把高亮收回第一行（键盘导航的基准）。
    setHi(0);
  }, [hit?.query]);

  function pick(id: string, label: string) {
    if (!hit) return;
    const { value: next, caret } = applyMentionPick(value, hit, label);
    onChange(next);
    onMentionAdd?.(id);
    setHit(null);
    // 受控 textarea 的光标要等 React 落完 DOM 再摆（写回 @名字 后光标停在名字后）。
    requestAnimationFrame(() => {
      taRef.current?.setSelectionRange(caret, caret);
      taRef.current?.focus();
    });
  }

  return (
    <div className="relative">
      <textarea
        ref={taRef}
        value={value}
        autoFocus={autoFocus}
        rows={rows}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setHit(detectMentionQuery(e.target.value, e.currentTarget.selectionStart));
        }}
        onKeyDown={(e) => {
          if (hit && candidates.length > 0) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setHi((i) => (i + 1) % candidates.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setHi((i) => (i - 1 + candidates.length) % candidates.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              const pickItem = candidates[hi];
              if (pickItem) pick(pickItem.id, pickItem.label);
              return;
            }
          }
          if (e.key === "Escape" && hit) {
            // Esc 先收弹层；弹层没开时透传（调用方拿去关浮层）。
            e.preventDefault();
            setHit(null);
            return;
          }
          onKeyDown?.(e);
        }}
        onBlur={() => {
          // 失焦收弹层，但点击候选项时 onMouseDown 会先 preventDefault
          // 保住焦点，选中不受影响。
          setHit(null);
        }}
        className={className}
      />
      {/* @ 选人浮层：候选 = 协作成员；没被邀请进协作的人不在列表里。 */}
      {hit ? (
        <div className="panel-pop absolute left-0 top-full z-30 mt-1 w-60 rounded-lg border border-foreground/12 bg-card py-1 shadow-panel-lg">
          {candidates.length > 0 ? (
            <ul className="max-h-44 overflow-y-auto" role="listbox">
              {candidates.map((u, i) => (
                <li key={u.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={i === hi}
                    // mousedown 而不是 click：textarea 不失焦，选中后接着打字。
                    onMouseDown={(e) => {
                      e.preventDefault();
                      pick(u.id, u.label);
                    }}
                    onMouseEnter={() => setHi(i)}
                    className={`flex w-full items-center gap-1.5 px-3 py-1.5 text-left text-xs transition ${
                      i === hi
                        ? "bg-foreground/[0.06] text-foreground"
                        : "text-muted-foreground hover:text-foreground"
                    }`}
                  >
                    <AtSign className="size-3 shrink-0 text-brand" />
                    {u.label}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="px-3 py-2 text-[11px] leading-relaxed text-muted-foreground">
              {mentionOptions.length > 0
                ? "没有匹配的协作者"
                : "还没有协作者——先通过「共享」邀请，被邀请的人才能被 @ 到"}
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
