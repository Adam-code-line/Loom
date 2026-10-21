"use client";

import { useMemo, useRef, useState, useEffect } from "react";
import { ArrowUp, Check, Square, Wand2 } from "lucide-react";

import { ModelSwitcher, defaultModelOption } from "@/components/chat/ModelSwitcher";
import type { Artifact, ArtifactBlockNode } from "@/lib/artifacts/types";
import { extractBlocksProposal, foldFences } from "@/lib/artifacts/normalize";
import { describeLayoutBlocks } from "@/lib/chat/block-catalog";
import { useChatStream } from "@/lib/hooks/use-chat-stream";
import { getBlock } from "@/lib/extensions/registry";
import { cn } from "@/lib/utils";

/**
 * 工作台左栏：与工件对话。
 *
 * 与普通对话页的区别是它会把自己的"上下文"注入 system prompt：
 * 当前工件的完整 JSON + 可用区块清单 + 输出契约（用 ```artifact``` 围栏回一个 blocks 数组）。
 * 因此模型的回复不是闲聊，而是可以直接应用的补丁——面板里出现「应用到工件」按钮。
 *
 * 应用是显式的：模型给出的提案不会自动覆盖用户的编辑，必须点一下确认。
 */

const SUGGESTIONS = [
  "把首屏标题改得更有冲击力",
  "加一段数据指标，突出增长速度",
  "补一个常见问题区块，回答价格与交付周期",
];

function buildSystemPrompt(artifact: Artifact): string {
  return [
    "你是 Loom 的工件精修助手。用户正在工作台里编辑一个落地页工件。",
    "",
    "当前工件的 JSON：",
    JSON.stringify(
      { name: artifact.name, themeId: artifact.themeId, blocks: artifact.blocks },
      null,
      2,
    ),
    "",
    "可用的区块类型（kind（名称）：props 结构）：",
    // 清单来自中央 Registry 的 Zod schema，而不是"当前用到了哪些区块"——
    // 否则模型只知道页面里已有的类型，无法新增区块（这是之前的一个真实缺陷）。
    describeLayoutBlocks(),
    "",
    "工作规则：",
    "1. 用户要求修改页面时，回一个 ```artifact 围栏，内容是应用修改后的**完整** blocks 数组。",
    "2. blocks 每项的格式：{ \"id\": 字符串, \"kind\": 区块类型, \"props\": 对象 }；id 可省略，系统会自动补。",
    "3. props 必须符合上面清单里的结构；新增区块时按清单给出的字段名填写。",
    "4. 只做用户要求的改动，其余区块原样保留（连同 props 一起回传）。",
    "5. 围栏之外用一句话说明你改了什么，不要长篇解释。",
    "6. 用户只是提问、不要求改页面时，正常回答即可，不要输出围栏。",
    "7. 主题（themeId）不能通过 blocks 修改，若用户想换肤，告诉他用顶栏的主题下拉。",
  ].join("\n");
}

export function ArtifactChat({
  artifact,
  onApplyBlocks,
}: {
  artifact: Artifact;
  onApplyBlocks: (blocks: ArtifactBlockNode[]) => void;
}) {
  const [model, setModel] = useState(defaultModelOption);
  const [text, setText] = useState("");
  const [appliedIds, setAppliedIds] = useState<string[]>([]);
  const listRef = useRef<HTMLDivElement>(null);

  const systemPrompt = useMemo(() => buildSystemPrompt(artifact), [artifact]);
  const stream = useChatStream({
    providerId: model.providerId,
    model: model.modelId,
    systemPrompt,
  });

  // 新消息到达时滚到底部（对话区很窄，不滚容易漏内容）
  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [stream.messages]);

  function submit(value?: string) {
    const trimmed = (value ?? text).trim();
    if (!trimmed || stream.isStreaming) return;
    stream.sendMessage(trimmed);
    setText("");
  }

  return (
    <div className="flex h-full min-w-0 flex-col">
      <div className="panel-header-surface flex shrink-0 items-center justify-between gap-2 border-b border-foreground/[0.07] px-3 py-2">
        {/* whitespace-nowrap：不给 nowrap 的话，空间不足时这四个字会被
            挤成一字一行的竖排（模型选择器曾经就是这样把它压瘪的）。 */}
        <span className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-xs font-medium text-foreground">
          <Wand2 className="size-3.5 text-muted-foreground" />
          对话精修
        </span>
        <ModelSwitcher value={model} onChange={setModel} />
      </div>

      <div ref={listRef} className="min-h-0 flex-1 space-y-3 overflow-y-auto p-3">
        {stream.messages.length === 0 ? (
          <div className="space-y-2 pt-4">
            <p className="px-1 text-xs leading-relaxed text-muted-foreground">
              用一句话描述想改的地方，模型会给出可一键应用的区块提案。
            </p>
            {SUGGESTIONS.map((s) => (
              <button
                key={s}
                type="button"
                onClick={() => submit(s)}
                className="block w-full rounded-lg border border-foreground/10 bg-card px-3 py-2 text-left text-xs text-foreground shadow-panel transition hover:border-foreground/25"
              >
                {s}
              </button>
            ))}
          </div>
        ) : (
          stream.messages.map((message) => {
            const isUser = message.role === "user";
            const proposal =
              !isUser && message.done
                ? extractBlocksProposal(message.content)
                : null;
            const applied = appliedIds.includes(message.id);
            const specLabels =
              proposal?.map((b) => getBlock(b.kind)?.label ?? b.kind) ?? [];

            return (
              <div
                key={message.id}
                className={cn("flex", isUser ? "justify-end" : "justify-start")}
              >
                <div
                  className={cn(
                    "max-w-[92%] space-y-2 rounded-xl px-3 py-2 text-xs leading-relaxed shadow-panel",
                    isUser
                      ? "border border-foreground/[0.06] bg-secondary text-foreground"
                      : "border border-foreground/10 bg-card text-foreground",
                  )}
                >
                  <p className="whitespace-pre-wrap">
                    {foldFences(message.content) ||
                      (message.done ? "（无内容）" : "正在思考…")}
                  </p>

                  {proposal ? (
                    <div className="space-y-2 rounded-lg border border-foreground/10 bg-muted/50 p-2">
                      <p className="text-[11px] text-muted-foreground">
                        提案：{specLabels.join(" → ")}
                      </p>
                      <button
                        type="button"
                        disabled={applied}
                        onClick={() => {
                          onApplyBlocks(proposal);
                          setAppliedIds((prev) => [...prev, message.id]);
                        }}
                        className={cn(
                          "inline-flex w-full items-center justify-center gap-1.5 rounded-md px-2 py-1.5 text-[11px] font-medium transition",
                          applied
                            ? "bg-muted text-muted-foreground"
                            : "bg-foreground text-background hover:opacity-90",
                        )}
                      >
                        {applied ? (
                          <>
                            <Check className="size-3" /> 已应用
                          </>
                        ) : (
                          <>
                            <Wand2 className="size-3" /> 应用到工件
                          </>
                        )}
                      </button>
                    </div>
                  ) : null}
                </div>
              </div>
            );
          })
        )}

        {stream.error ? (
          <p className="rounded-lg border border-destructive/30 bg-destructive/[0.04] p-2 text-[11px] text-destructive">
            {stream.error}
          </p>
        ) : null}
      </div>

      <div className="shrink-0 border-t border-foreground/[0.07] p-2.5">
        <div className="flex items-end gap-1.5">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                submit();
              }
            }}
            rows={2}
            placeholder="描述你想改的地方…"
            className="max-h-32 flex-1 resize-none rounded-lg border border-foreground/12 bg-card px-2.5 py-2 text-xs leading-relaxed text-foreground shadow-panel outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
          />
          {stream.isStreaming ? (
            <button
              type="button"
              onClick={stream.stop}
              title="停止生成"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-foreground/12 bg-card text-muted-foreground shadow-panel transition hover:text-foreground"
            >
              <Square className="size-3.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => submit()}
              disabled={!text.trim()}
              title="发送"
              className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-foreground text-background transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-40"
            >
              <ArrowUp className="size-4" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
