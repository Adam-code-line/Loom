"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArrowUpRight, Loader2, Pencil, X } from "lucide-react";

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
 * 单个块的操作条：平时隐藏，鼠标移到块上（或键盘聚焦）时出现。
 */
export function BlockActions({
  block,
  editing,
  onToggleEdit,
}: {
  block: ParsedBlock;
  /** 编辑面板当前是否展开，用于把按钮显示成"关闭"。 */
  editing?: boolean;
  /** 该块支持就地编辑时才传（pending / artifact 没有可编辑的属性）。 */
  onToggleEdit?: () => void;
}) {
  const { busy, promote } = usePromote();

  // artifact 块自带「提升为工件」入口，不再叠一层；pending 还没成型，无从转换。
  if (block.kind === "artifact" || block.kind === "pending") return null;

  const draft = draftFromBlock(block);

  return (
    // 展开编辑面板时保持常亮：否则鼠标一移开，面板还在、按钮却消失了。
    <div
      className={`absolute right-1.5 top-1.5 z-10 flex items-center gap-1 transition-opacity focus-within:opacity-100 group-hover/block:opacity-100 ${
        editing ? "opacity-100" : "opacity-0"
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
      className="mt-2 inline-flex items-center gap-1 rounded-md border border-foreground/12 bg-card px-2 py-1 text-[11px] font-medium text-muted-foreground shadow-panel transition hover:border-foreground/25 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-45"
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
