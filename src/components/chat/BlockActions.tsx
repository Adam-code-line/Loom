"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Check, Copy, FilePlus2, FileStack, Loader2, MessageSquareText, Pencil, X } from "lucide-react";

import { createAndSave } from "@/lib/artifacts/store";
import { draftFromBlock, draftFromBlocks } from "@/lib/artifacts/promote";
import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import type { Artifact } from "@/lib/artifacts/types";

/**
 * 对话里"块"的操作入口：转成工件（去工作台编辑、复用）。
 *
 * 这是本项目的核心主张：对话不是终点，里面的每一块（一段话、一张图）
 * 都是可复用的积木——能单独存成工件、能在工作台里改、能被页面引用。
 *
 * 注意这里**不是**"导出成一个页面文件"：转出来的仍然是同样的块，
 * 保持对话里原本的样子与尺寸，只是换了个容器（工件），
 * 以便单独编辑和复用。
 */

/** 落库 + 跳转工作台。跳转前必须等 POST 完成：工作台是按 id 查库的。 */
function usePromote() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function promote(draft: Partial<Artifact> | null): Promise<void> {
    if (!draft || busy) return;
    setBusy(true);
    // 跳转后本组件会被卸载，所以这里不需要再 setBusy(false)；
    // 保持 busy 可以挡住跳转途中的重复点击。
    const artifact = await createAndSave(draft);
    router.push(`/workspace/${artifact.id}`);
  }

  return { busy, promote };
}

const CHIP =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card/95 px-1.5 py-1 text-[11px] font-medium text-foreground shadow-panel backdrop-blur transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-45";

/**
 * 整条消息复制（AI 回答与用户消息共用）。
 *
 * 复制的是 `message.content` **原文**——与 CodeBlock 复制代码原文同一哲学：
 * assistant 的 markdown 含块围栏原样带走（贴到别处仍可解析），
 * user 就是原始输入。出现时机由调用方控制（气泡悬浮时浮现）。
 *
 * 剪贴板失败（http 非安全上下文 / 权限拒绝）显式报错，不给假成功。
 */
export function MessageCopyButton({
  text,
  compact = false,
}: {
  text: string;
  /** 紧凑模式：纯图标圆钮（用户气泡旁），文案靠 title。 */
  compact?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function copy() {
    setError(null);
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      setError("复制失败，浏览器可能未授权剪贴板");
    }
  }

  if (compact) {
    return (
      <button
        type="button"
        onClick={() => void copy()}
        disabled={!text.trim()}
        title={error ?? (copied ? "已复制" : "复制这条消息")}
        aria-label="复制这条消息"
        className="inline-flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground opacity-0 transition hover:bg-muted/60 hover:text-foreground focus-visible:opacity-100 group-hover/msg:opacity-100 disabled:cursor-not-allowed"
      >
        {copied ? (
          <Check className="size-3.5 text-emerald-600" />
        ) : (
          <Copy className="size-3.5" />
        )}
      </button>
    );
  }

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => void copy()}
        disabled={!text.trim()}
        title="复制这条回答的原文（markdown 含块围栏，贴到别处仍可解析）"
        className={CHIP}
      >
        {copied ? (
          <Check className="size-3 text-emerald-600" />
        ) : (
          <Copy className="size-3" />
        )}
        {copied ? "已复制" : "复制"}
      </button>
      {error ? (
        <span className="mt-2 max-w-40 truncate text-[11px] text-destructive" title={error}>
          {error}
        </span>
      ) : null}
    </span>
  );
}

/**
 * 单个块的操作条：平时隐藏，鼠标移到块上（或键盘聚焦）时出现。
 */
export function BlockActions({
  block,
  editing,
  asking,
  onToggleEdit,
  onToggleAsk,
}: {
  block: ParsedBlock;
  /** 编辑面板当前是否展开，用于把按钮显示成"关闭"。 */
  editing?: boolean;
  /** 追问面板当前是否展开。 */
  asking?: boolean;
  /** 该块支持就地编辑时才传（pending / artifact 没有可编辑的属性）。 */
  onToggleEdit?: () => void;
  /** 当前环境支持追问面板时才传（预览 / 分享页没有对话可发，不渲染按钮）。 */
  onToggleAsk?: () => void;
}) {
  const { busy, promote } = usePromote();

  // artifact 块自带「提升为工件」入口，不再叠一层；pending 还没成型、degraded
  // 是解析失败的提示卡，两者都无从转换（也不能编辑）。
  if (block.kind === "artifact" || block.kind === "pending" || block.kind === "degraded") {
    return null;
  }

  const draft = draftFromBlock(block);

  return (
    // 展开编辑/追问面板时保持常亮：否则鼠标一移开，面板还在、按钮却消失了。
    <div
      className={`absolute right-1.5 top-1.5 z-10 flex items-center gap-1 transition-opacity focus-within:opacity-100 group-hover/block:opacity-100 ${
        editing || asking ? "opacity-100" : "opacity-0"
      }`}
    >
      {onToggleEdit ? (
        <button
          type="button"
          onClick={onToggleEdit}
          title={
            editing
              ? "收起编辑面板"
              : "就地改这一块的内容（改完写回消息，下一轮 AI 也能看到）"
          }
          className={CHIP}
        >
          {editing ? (
            <X className="size-3" />
          ) : (
            <Pencil className="size-3" />
          )}
          {editing ? "收起" : "编辑"}
        </button>
      ) : null}

      {onToggleAsk ? (
        <button
          type="button"
          onClick={onToggleAsk}
          title={
            asking
              ? "收起追问面板"
              : "就这一块向 AI 追问（引用块的当前内容，不用复制粘贴）"
          }
          className={CHIP}
        >
          {asking ? (
            <X className="size-3" />
          ) : (
            <MessageSquareText className="size-3" />
          )}
          {asking ? "收起" : "追问"}
        </button>
      ) : null}

      <button
        type="button"
        onClick={() => void promote(draft)}
        disabled={!draft || busy}
        title={
          draft
            ? "把这一块单独存成工件，去工作台编辑与复用"
            : "这一块还无法折算成工件（内容为空或区块未注册）"
        }
        className={CHIP}
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <ArrowUpRight className="size-3" />
        )}
        转工件
      </button>
    </div>
  );
}

/**
 * 整条回答 → 文档（P0 的核心入口）。
 *
 * 与「转工件」的分工：
 *   - 转工件 = 把块收进一个**页面**（带主题、可发布、逐块精修）；
 *   - 存为文档 = 把这条回答的**原文**存成一篇稿子（markdown + 围栏，可搜索、可导出）。
 *
 * 第一次点会建一份**本会话的草稿**（inbox），之后在同一会话里再点会**追加**进那份
 * （服务端按 messageId 去重，重复点不会灌两遍）。草稿在 /docs 里单独一组，
 * 觉得可以了就点「移出草稿」正式化（决策 #1：隐式收集篮 + 显式定稿）。
 *
 * 为什么跳转：与「转工件」保持一致，用户点完要能看到结果；留在对话里
 * 只能弹一句"已保存"，还得自己去列表里找。
 */
export function MessageToDocButton({ messageId }: { messageId: string }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ messageId, inbox: true }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { document?: { id?: string } };
      if (!data.document?.id) throw new Error("服务端没有返回文档 id");
      router.push(`/docs/${data.document.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
      setBusy(false);
    }
  }

  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => void save()}
        disabled={busy}
        title="把这条回答存成文档（进本会话草稿，可在文档页移出草稿正式化）"
        className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <FilePlus2 className="size-3" />
        )}
        存为文档
      </button>
      {error ? (
        <span className="mt-2 max-w-40 truncate text-[11px] text-destructive" title={error}>
          {error}
        </span>
      ) : null}
    </span>
  );
}

/**
 * 整个会话 → 一份文档（会话级一键定稿）。
 *
 * 与单条「存为文档」的分工：单条是"这一条回答进草稿"；这个是**兜底收口**——
 * 不想逐条点的时候，一键把全部问答按时间序合并进同一份会话草稿。
 * 服务端按 messageId 去重：单条定稿收过的内容不会灌第二遍，之后新增的
 * 问答再点一次就补进来，所以可以反复点（增量补全，不是重复拷贝）。
 *
 * 放顶栏而不是消息上：它是"会话级"动作，与消息无关；图标按钮省顶栏空间，
 * 语义靠 title 提示。
 */
export function ConversationToDocButton({
  conversationId,
}: {
  conversationId: string;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/documents", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ conversationId, inbox: true }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { document?: { id?: string } };
      if (!data.document?.id) throw new Error("服务端没有返回文档 id");
      router.push(`/docs/${data.document.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : "保存失败");
      setBusy(false);
    }
  }

  return (
    <span className="relative inline-flex">
      <button
        type="button"
        onClick={() => void save()}
        disabled={busy}
        title="把整个会话存成一篇文档（全部问答按顺序合并进本会话草稿，可在文档页移出草稿正式化）"
        className="inline-flex items-center justify-center rounded-lg p-1.5 text-muted-foreground transition hover:bg-card hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
      >
        {busy ? (
          <Loader2 className="size-4 animate-spin" />
        ) : (
          <FileStack className="size-4" />
        )}
      </button>
      {error ? (
        <span className="absolute right-0 top-full mt-1 max-w-56 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] text-destructive shadow-panel">
          {error}
        </span>
      ) : null}
    </span>
  );
}

/**
 * 整条消息 → 一个工件（多个块）。
 *
 * 文字变 text 区块、图表变 chart 区块，按对话里的顺序拼起来，
 * 每块保持原本的渲染尺寸——所以得到的是"一组可在页面里展示的块"，
 * 而不是把一段对话压成一个整页文件。
 *
 * 至少 2 个区块才出现：只有 1 块时，用块级那个「转工件」就够了。
 */
export function MessageToArtifactButton({ blocks }: { blocks: ParsedBlock[] }) {
  const { busy, promote } = usePromote();
  const draft = useMemo(() => draftFromBlocks(blocks), [blocks]);

  if (!draft || (draft.blocks?.length ?? 0) < 2) return null;

  return (
    <button
      type="button"
      onClick={() => void promote(draft)}
      disabled={busy}
      title="把这条回复里的文字与图表按原顺序收集成工件，可在工作台里逐块编辑"
      className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
    >
      {busy ? (
        <Loader2 className="size-3 animate-spin" />
      ) : (
        <ArrowUpRight className="size-3" />
      )}
      整条转工件
    </button>
  );
}
