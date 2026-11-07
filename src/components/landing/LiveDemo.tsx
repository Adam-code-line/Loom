"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Loader2, SendHorizontal, Sparkles, Square } from "lucide-react";

import { Button } from "@/components/ui/button";
import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import {
  BlockPending,
  CanvasBlock,
  ChartBlock,
  ComponentBlock,
  FormBlock,
  MarkdownBlock,
  TableBlock,
} from "@/components/render";
import { parseBlocks, type ParsedBlock } from "@/lib/chat/blocks-parser";
import { useDemoStream } from "@/lib/hooks/use-demo-stream";
import { landingDemoScript } from "@/content/demo-script";
import type { ChatMessage } from "@/lib/chat/types";
import { landing } from "@/content/landing";
import { Scene3dReplayBar, Scene3dShowcase } from "@/components/landing/Scene3dShowcase";

/**
 * Landing 的"活 Hero"：本地模拟的流式演示，不依赖任何 API。
 *
 * 为什么不走 `/api/chat`：demo Provider 只在没配任何真实 Key 时注册，
 * 配好 Key 的环境里演示会整体失效。改为 `useDemoStream` 在浏览器里
 * 本地播放预置剧本（`content/demo-script.ts`，与 demo Provider 同一份
 * 文本、同一套节奏），配没配 Key 都能演示。
 *
 * 与对话页（ChatPanel）的三点区别，都有明确理由：
 *   1. **不落库**：不用 useConversationSync——会话只活在内存里，关掉即散，
 *      不往用户的对话列表里塞演示数据；
 *   2. **数据源是本地剧本**：渲染链路（parseBlocks → 块调度 → 渲染器）与
 *      真实对话完全一致，只有"token 从哪来"不同；
 *   3. **只读渲染**：不走 MessageBubble / ChatBlock（它们带"存成文档 /
 *      提升为工件"等会写库的出口），直接复用 render/ 下的真渲染器。
 *      图表悬浮取值、表格排序仍然可玩，但任何按钮都碰不到用户数据。
 *
 * 贴底跟随与 MessageList 同一套判据：只在真正的 scroll 事件里更新"是否贴底"，
 * 内容变高不触发 scroll，所以不会把正在阅读的访客拽走。
 */

/** 演示剧本只组装一次（模块级常量）：它是纯文本拼接，没有响应性需求。 */
const DEMO_SCRIPT = landingDemoScript();

export function LiveDemo() {
  const { messages, sendMessage, stop, reset, isStreaming } = useDemoStream(DEMO_SCRIPT);
  const [text, setText] = useState("");
  /**
   * 演示面板的两种形态。默认"流式"：three.js 的 chunk 只在访客主动切到
   * 3D 场景时才下载（Scene3dShowcase → Scene3dBlock 内部 dynamic），首屏零增量。
   * 切走时流式播放不中断——回来还在原进度，与"演示是真的在跑"一致。
   */
  const [tab, setTab] = useState<"stream" | "scene3d" | "voxel">("stream");
  /** 3D/体素演示的重放计数：重放按钮 +1，各自重新流一遍（互不影响）。 */
  const [scene3dRun, setScene3dRun] = useState(0);
  const [voxelRun, setVoxelRun] = useState(0);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  /** 流式内容列：图表成型时的异步撑高发生在它身上。 */
  const contentRef = useRef<HTMLDivElement | null>(null);
  const stick = useRef(true);
  /** 记住的上一次 scrollTop：降级判定的基准（见 onScroll 注释）。 */
  const lastScrollTop = useRef(0);
  /** 最后一次发送的问题：重放时原样再来一遍。 */
  const lastPrompt = useRef<string | null>(null);

  /**
   * 与 MessageList 同款判据：只有 scrollTop 变小才证明"用户想离开"。
   *
   * 这里的教训是血换的：旧版把 onScroll 放进跟随 effect 开头每帧直读，
   * 图表块成型那一帧内容暴涨 280px，distance > 阈值把 stick 误置 false，
   * 此后没有滚动就没有 scroll 事件，stick 再也不会恢复——跟随整体自锁死
   * （真机采样 374 帧里 322 帧距底超 50px）。判据改为"只认 scrollTop
   * 变小"后，内容增长与视口伸缩都不会误降级，也就不存在锁死路径。
   */
  const onScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const distance = el.scrollHeight - el.scrollTop - el.clientHeight;
    const goingUp = el.scrollTop < lastScrollTop.current - 1;
    lastScrollTop.current = el.scrollTop;
    if (goingUp) {
      // 任何真实的用户上滚都立即脱离（与 MessageList 同步修复）：
      // 旧版要求 distance ≥ 96px，贴底 rAF 会把触控板的小步幅滚动
      // 永远困在阈值内，流式播放时向上滚动难脱离。
      stick.current = false;
    } else if (distance < 96) {
      stick.current = true;
    }
  };

  // 内容变化时跟随到底（仅当用户没往上翻）。注意**不在 effect 里直读
  // onScroll**——块成型帧 distance 暴涨会在这里误降级（见上）。
  // rAF 里写 scrollTop，避免一帧内多次读写。
  useEffect(() => {
    if (!stick.current) return;
    const el = scrollRef.current;
    const id = requestAnimationFrame(() => {
      if (el) el.scrollTop = el.scrollHeight;
    });
    return () => cancelAnimationFrame(id);
  }, [messages, isStreaming]);

  const started = messages.length > 0;
  const finished = started && !isStreaming;

  // 图表块的 SVG 要等容器量出宽度才撑到真实高度——这次撑高不经过任何
  // React state、也不触发 scroll 事件，上面的 effect 感知不到。用
  // ResizeObserver 盯住内容列与容器自身，still stick 就补一次贴底
  // （与 MessageList 的边角修复同款）。scrollTo 不改变被观察元素的高度，
  // 回调不会自激；它触发的 scroll 里 scrollTop 只增不减，不会误降级。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (!stick.current) return;
      el.scrollTop = el.scrollHeight;
    });
    if (contentRef.current) ro.observe(contentRef.current);
    ro.observe(el);
    return () => ro.disconnect();
  }, [started]);

  const submit = () => {
    const t = text.trim();
    if (!t || isStreaming) return;
    lastPrompt.current = t;
    setText("");
    void sendMessage(t);
  };

  const replay = () => {
    reset();
    const prompt = lastPrompt.current ?? landing.hero.demoPrompts[0];
    void sendMessage(prompt);
  };

  return (
    <div className="mx-auto mt-10 w-full max-w-[920px]">
      <div className="overflow-hidden rounded-2xl border border-foreground/10 bg-card shadow-panel-lg brand-glow">
        {/* 标题条：给"这是真的在跑"一个明确的容器身份 */}
        <div className="panel-header-surface flex items-center justify-between gap-3 border-b border-foreground/[0.07] px-5 py-2.5">
          <span className="flex items-center gap-2 text-xs text-muted-foreground">
            <span
              className={`size-1.5 rounded-full ${
                tab === "stream" && isStreaming ? "animate-pulse bg-brand" : "bg-muted-foreground/40"
              }`}
            />
            {tab === "scene3d"
              ? "三维场景 · 同一套块协议"
              : tab === "voxel"
                ? "体素小屋 · 同一套块协议"
                : isStreaming
                  ? "正在流式生成…"
                  : started
                    ? "演示完成"
                    : "现场演示 · 内置 Provider"}
          </span>
          <span className="flex items-center gap-2">
            {/* 形态切换：流式对话 / 3D 场景 / MC 小屋（互斥，不并排——都塞在 Hero 里会互相抢） */}
            <span className="flex rounded-lg border border-foreground/10 bg-foreground/[0.04] p-0.5">
              {(["stream", "scene3d", "voxel"] as const).map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={`rounded-md px-2.5 py-1 text-xs transition ${
                    tab === t
                      ? "bg-card font-medium text-foreground shadow-sm"
                      : "text-muted-foreground hover:text-foreground"
                  }`}
                >
                  {landing.hero.demoTabs[t]}
                </button>
              ))}
            </span>
            {tab === "stream" && isStreaming ? (
              <Button variant="ghost" size="sm" onClick={stop}>
                <Square className="size-3.5" /> 停止
              </Button>
            ) : tab === "stream" && started ? (
              <Button variant="ghost" size="sm" onClick={replay}>
                <Loader2 className="size-3.5" /> 重放
              </Button>
            ) : null}
          </span>
        </div>

        {tab !== "stream" ? (
          <>
            {/* 3D 场景 / MC 小屋：与流式 tab 同一条渲染链路（parseBlocks pending →
                真渲染器），three 在围栏闭合、场景成型那一刻才按需下载。
                注意 tab 名与 demo 键是两套词表：scene3d tab 装的是 loom（织机绸缎），
                voxel tab 装的是 villager（MC 小屋）——显式映射，不硬塞类型断言 */}
            <div className="max-h-[460px] min-h-[320px] overflow-y-auto">
              <Scene3dShowcase
                key={tab}
                run={tab === "scene3d" ? scene3dRun : voxelRun}
                demo={tab === "voxel" ? "villager" : "loom"}
              />
            </div>
            <Scene3dReplayBar
              onReplay={
                tab === "scene3d"
                  ? () => setScene3dRun((r) => r + 1)
                  : () => setVoxelRun((r) => r + 1)
              }
              hint={tab === "scene3d" ? landing.hero.scene3dHint : landing.hero.voxelHint}
            />
          </>
        ) : (
          <>
            {/* 流式区：内滚 + 贴底跟随 */}
            <div
              ref={scrollRef}
              onScroll={onScroll}
              className="max-h-[460px] min-h-[320px] overflow-y-auto px-6 py-5"
            >
              {started ? (
                <div ref={contentRef} className="flex flex-col gap-4">
                  {messages.map((m) => (
                    <DemoMessage key={m.id} message={m} />
                  ))}
                </div>
              ) : (
                <div className="flex h-[260px] flex-col items-center justify-center text-center">
                  <Sparkles className="size-6 text-brand/70" />
                  <p className="mt-3 text-sm text-muted-foreground">
                    点下面任意一条问题，或直接输入——
                    <br />
                    接下来是真的流式渲染。
                  </p>
                </div>
              )}
            </div>

            {/* 输入条：真的能发 */}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
              className="flex gap-2 border-t border-foreground/[0.07] p-3.5"
            >
              <input
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder={landing.hero.placeholder}
                className="h-11 flex-1 rounded-xl bg-transparent px-4 text-sm text-foreground outline-none placeholder:text-muted-foreground"
              />
              <Button type="submit" size="sm" disabled={isStreaming || !text.trim()} className="rounded-xl">
                <SendHorizontal className="size-4" /> 发送
              </Button>
            </form>
          </>
        )}
      </div>

      {/* 预置问题：未开始时展示，点一条即播 */}
      {!started && tab === "stream" && (
        <div className="mt-3 flex flex-wrap justify-center gap-2">
          {landing.hero.demoPrompts.map((p) => (
            <button
              key={p}
              onClick={() => {
                lastPrompt.current = p;
                void sendMessage(p);
              }}
              className="rounded-full border border-brand/25 bg-brand/[0.06] px-3.5 py-1.5 text-xs text-brand transition hover:border-brand/50 hover:bg-brand/10"
            >
              {p}
            </button>
          ))}
        </div>
      )}

      {finished && tab === "stream" && (
        <p className="mt-3 text-center text-xs text-muted-foreground">
          这只是渲染层的展示模式——{" "}
          <Link href="/c/new" className="text-brand underline underline-offset-2">
            去对话页
          </Link>{" "}
          可以追问、就地编辑、收藏成工件。
        </p>
      )}
    </div>
  );
}

/** 单条消息：user 右侧灰泡；assistant 走真渲染器（不经 ChatBlock，见文件头说明）。 */
function DemoMessage({ message }: { message: ChatMessage }) {
  if (message.role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] rounded-2xl rounded-br-md border border-foreground/[0.06] bg-secondary px-4 py-2.5 text-sm leading-relaxed text-foreground">
          <p className="whitespace-pre-wrap">{message.content}</p>
        </div>
      </div>
    );
  }
  return <DemoAssistant message={message} />;
}

/** assistant 主体。hooks 必须在无条件下调用，所以独立成组件而不是写在内联分支里。 */
function DemoAssistant({ message }: { message: ChatMessage }) {
  const streaming = message.done === false;
  const blocks = useMemo(
    () => parseBlocks(message.content, { pending: streaming, messageId: message.id }),
    [message.content, streaming, message.id],
  );

  const ctx = useMemo<BlockContextValue>(
    () => ({
      ask: () => {},
      canAsk: false,
      patch: () => {},
      canPatch: false,
      streaming,
    }),
    [streaming],
  );

  const empty = !message.done && !message.content;

  return (
    <div className="flex justify-start">
      <div className="w-full max-w-[95%]">
        {empty ? (
          <ThinkingLite />
        ) : (
          <BlockContextProvider value={ctx}>
            <div className="space-y-2">
              {blocks.map((b) => (
                <DemoBlock key={b.id} block={b} />
              ))}
            </div>
            {streaming && (
              <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse bg-foreground/40 align-middle" />
            )}
            {/* 收尾的用量行与对话页 MessageBubble 同款：演示也要"像真的"。 */}
            {!streaming && (message.usage || message.aborted) && (
              <div className="mt-1.5 flex items-center gap-2 px-1 text-xs text-muted-foreground">
                {message.aborted && <span>已停止</span>}
                {message.usage && (
                  <span className="font-mono">
                    in {message.usage.inputTokens.toLocaleString()} · out{" "}
                    {message.usage.outputTokens.toLocaleString()}
                  </span>
                )}
              </div>
            )}
          </BlockContextProvider>
        )}
      </div>
    </div>
  );
}

/**
 * 按 kind 分发到真渲染器。
 *
 * artifact 例外：真 ArtifactBlock 带"提升为工件"入口，点了会创建真实工件——
 * 演示页一律换成占位说明，把完整交互留给对话页。
 */
function DemoBlock({ block }: { block: ParsedBlock }) {
  switch (block.kind) {
    case "markdown":
      return <MarkdownBlock source={block.source} />;
    case "chart":
      return <ChartBlock block={block} />;
    case "canvas":
      return <CanvasBlock block={block} />;
    case "table":
      return <TableBlock block={block} />;
    case "form":
      return <FormBlock block={block} />;
    case "component":
      return <ComponentBlock block={block} />;
    case "artifact":
      return (
        <div className="rounded-xl border border-dashed border-brand/40 bg-brand/[0.05] px-4 py-3 text-xs leading-relaxed text-muted-foreground">
          整页提案已生成。在{" "}
          <Link href="/c/new" className="text-brand underline underline-offset-2">
            对话页
          </Link>{" "}
          可以把它提升为工件，逐块精修后发布。
        </div>
      );
    case "pending":
      return <BlockPending kind={block.fenceKind} received={block.received} />;
    default:
      return null;
  }
}

/** 等首帧的轻态：demo 的首字几乎是即时的，这里只是防一下空窗。 */
function ThinkingLite() {
  return (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      <Loader2 className="size-3.5 animate-spin" /> 正在组织块…
    </div>
  );
}
