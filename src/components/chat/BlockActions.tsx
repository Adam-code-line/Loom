"use client";

import { useContext, useState } from "react";
import { QueryClientContext } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Check, Copy, FilePlus2, FileStack, Loader2, MessageSquareText, Pencil, X } from "lucide-react";

import type { ParsedBlock } from "@/lib/chat/blocks-parser";
import { mascotSend } from "@/lib/mascot/store";
import { invalidateDocCaches } from "@/lib/queries/documents";
import { useBlockContext } from "@/components/render/block-context";

/**
 * 对话里"块"的操作入口（工件退役 §7.1 后的形态）：
 *
 *   - 编辑 / 追问：就地交互（与块编辑方案共用）；
 *   - 存为文档：把**这一块**的原始围栏存进本会话的文档草稿（messageId
 *     由 BlockContext 提供；预览 / 分享页没有源消息，按钮自然不渲染）。
 *
 * 「转工件」入口已退役：收藏与沉淀统一走文档（原工件能力里唯一不重叠的
 * "页面级主题"随 themeId 迁移一并退役，见方案 §7.3）。
 */

const CHIP =
  "inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card/95 px-1.5 py-1 text-2xs font-medium text-foreground shadow-panel backdrop-blur transition hover:border-foreground/25 disabled:cursor-not-allowed disabled:opacity-45";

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
        <span className="mt-2 max-w-40 truncate text-2xs text-destructive" title={error}>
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
  /** 该块支持就地编辑时才传（pending / degraded 没有可编辑的属性）。 */
  onToggleEdit?: () => void;
  /** 当前环境支持追问面板时才传（预览 / 分享页没有对话可发，不渲染按钮）。 */
  onToggleAsk?: () => void;
}) {
  const ctx = useBlockContext();

  // pending 还没成型、degraded 是解析失败的提示卡，两者都无从转换（也不能编辑）。
  if (block.kind === "pending" || block.kind === "degraded") {
    return null;
  }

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

      {ctx.messageId ? <BlockToDocButton block={block} messageId={ctx.messageId} /> : null}
    </div>
  );
}

/**
 * 单块「存为文档」（§7.1 补位）：把这一块的**原始围栏**存进本会话的
 * 文档草稿。服务端按 messageId 重解析消息、按 blockId 定位原始 span——
 * 保真入库，不重新序列化（就地编辑过的块，用户改的就是原文）。
 */
function BlockToDocButton({ block, messageId }: { block: ParsedBlock; messageId: string }) {
  const router = useRouter();
  // 组件也可能被无 Provider 的独立渲染场景挂载；缓存失效是增强，不阻断保存。
  const queryClient = useContext(QueryClientContext);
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
        body: JSON.stringify({ messageId, blockId: block.id, inbox: true }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      const data = (await res.json()) as { document?: { id?: string } };
      if (!data.document?.id) throw new Error("服务端没有返回文档 id");
      // 结茧庆祝：文档是鲁姆"织好的布"（方案 §3.1）。
      mascotSend("DOC_SAVED");
      if (queryClient) invalidateDocCaches(queryClient);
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
        title="把这一块单独存进本会话的文档草稿（原文原样入库，可在文档页移出草稿正式化）"
        className={CHIP}
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <FilePlus2 className="size-3" />
        )}
        存为文档
      </button>
      {error ? (
        <span className="mt-2 max-w-40 truncate text-2xs text-destructive" title={error}>
          {error}
        </span>
      ) : null}
    </span>
  );
}

/**
 * 整条回答 → 文档（P0 的核心入口）。
 *
 * 存为文档 = 把这条回答的**原文**存成一篇稿子（markdown + 围栏，可搜索、可导出）。
 * 工件退役后（§7.1）它是消息级唯一的"沉淀"入口；块级的同款按钮见 BlockActions。
 *
 * 第一次点会建一份**本会话的草稿**（inbox），之后在同一会话里再点会**追加**进那份
 * （服务端按 messageId 去重，重复点不会灌两遍）。草稿在 /docs 里单独一组，
 * 觉得可以了就点「移出草稿」正式化（决策 #1：隐式收集篮 + 显式定稿）。
 *
 * 为什么跳转：与其它保存动作保持一致，用户点完要能看到结果；留在对话里
 * 只能弹一句"已保存"，还得自己去列表里找。
 */
export function MessageToDocButton({ messageId }: { messageId: string }) {
  const router = useRouter();
  const queryClient = useContext(QueryClientContext);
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
      // 结茧庆祝：文档是鲁姆"织好的布"（方案 §3.1）。
      mascotSend("DOC_SAVED");
      if (queryClient) invalidateDocCaches(queryClient);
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
        className="inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
      >
        {busy ? (
          <Loader2 className="size-3 animate-spin" />
        ) : (
          <FilePlus2 className="size-3" />
        )}
        存为文档
      </button>
      {error ? (
        <span className="mt-2 max-w-40 truncate text-2xs text-destructive" title={error}>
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
 * 放在输入卡片的工具条右组（原在顶栏）：它是"会话级"动作，但触发点离输入
 * 动作更近；只在会话落库后渲染（调用方按 conversationId 条件挂载）。
 */
export function ConversationToDocButton({
  conversationId,
}: {
  conversationId: string;
}) {
  const router = useRouter();
  const queryClient = useContext(QueryClientContext);
  const [busy, setBusy] = useState(false);

  async function save() {
    if (busy) return;
    setBusy(true);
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
      // 结茧庆祝：文档是鲁姆"织好的布"（方案 §3.1）。
      mascotSend("DOC_SAVED");
      if (queryClient) invalidateDocCaches(queryClient);
      router.push(`/docs/${data.document.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败");
      setBusy(false);
    }
  }

  return (
    <button
      type="button"
      onClick={() => void save()}
      disabled={busy}
      aria-label="把整个会话存成一篇文档"
      title="把整个会话存成一篇文档（全部问答按顺序合并进本会话草稿，可在文档页移出草稿正式化）"
      className="inline-flex h-7 shrink-0 animate-in items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground fade-in-0 transition hover:bg-foreground/[0.06] hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45 duration-150"
    >
      {busy ? (
        <Loader2 className="size-3.5 animate-spin" />
      ) : (
        <FileStack className="size-3.5" />
      )}
      <span className="hidden sm:inline">存为文档</span>
      <span className="sr-only">把整个会话存成一篇文档</span>
    </button>
  );
}

