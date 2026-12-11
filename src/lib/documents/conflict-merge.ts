import { scanBlockSpans } from "@/lib/chat/blocks-parser";

/**
 * 保存冲突的块级降级（C4，docs/03-文档系统与协作/实时协作优化方案.md）。
 *
 * 409 时用户只有"全要服务端 / 全要我的"两个粗暴选项，实际冲突往往只是
 * 一两段不同。这里把两份 content 切成可对齐的单元（围栏块 + markdown
 * 段落），给出：
 *   - 差异摘要：哪些单元不同、各自字数；
 *   - 逐块采纳：勾选"用服务端这一块"，其余保留本地，再整体覆盖保存。
 *
 * 切分粒度不是 `scanBlockSpans` 的 span（纯文本会在一个 span 里），而是
 * 在 markdown span 内再按空行切段——否则一整篇纯文本只有"一块不同"，
 * 逐块采纳退化回整份覆盖。围栏块保持不可再分（JSON 拆开没有意义）。
 *
 * 只在两边单元数一致且同序可对齐时提供逐块操作；数不一致（有人增删了
 * 段落/围栏块）说明结构已经分叉，块级合并会拼出语义错误的内容——此时
 * 退回整份二选一。
 */

export interface ConflictUnit {
  kind: string;
  /** 在原文里的起止（左闭右开）。 */
  start: number;
  end: number;
  raw: string;
}

export interface ConflictBlockDiff {
  index: number;
  kind: string;
  /** 本地单元的可读预览（折叠空白、截断）。 */
  local: string;
  /** 服务端单元的可读预览。 */
  server: string;
  localChars: number;
  serverChars: number;
}

export interface ConflictSummary {
  /** 两边单元数一致 = 可以逐块采纳。 */
  comparable: boolean;
  localBlocks: number;
  serverBlocks: number;
  localChars: number;
  serverChars: number;
  changed: ConflictBlockDiff[];
}

/**
 * 对齐单元：围栏块原样一块；markdown span 按空行切段。
 *
 * 段尾的分隔空行并进前一段，替换时排版随块一起走；首尾纯空白段丢弃
 * （它们不影响内容，也不会成为"一块差异"）。
 */
export function conflictUnits(content: string): ConflictUnit[] {
  const units: ConflictUnit[] = [];
  for (const span of scanBlockSpans(content)) {
    if (span.kind !== "markdown") {
      units.push({ kind: span.kind, start: span.start, end: span.end, raw: span.raw });
      continue;
    }
    const text = content.slice(span.start, span.end);
    const separator = /\n[ \t]*\n+/g;
    let last = 0;
    let match: RegExpExecArray | null;
    const push = (from: number, to: number) => {
      const raw = text.slice(from, to);
      if (!raw.trim()) return;
      units.push({ kind: "markdown", start: span.start + from, end: span.start + to, raw });
    };
    while ((match = separator.exec(text)) !== null) {
      push(last, match.index + match[0].length);
      last = match.index + match[0].length;
    }
    push(last, text.length);
  }
  return units;
}

function preview(unit: ConflictUnit, max = 96): string {
  const flat = unit.raw.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function charCount(text: string): number {
  return text.replace(/\s/g, "").length;
}

export function summarizeConflict(localContent: string, serverContent: string): ConflictSummary {
  const localUnits = conflictUnits(localContent);
  const serverUnits = conflictUnits(serverContent);
  const comparable = localUnits.length === serverUnits.length && localUnits.length > 0;

  const changed: ConflictBlockDiff[] = [];
  if (comparable) {
    for (let index = 0; index < localUnits.length; index += 1) {
      const local = localUnits[index]!;
      const server = serverUnits[index]!;
      if (local.kind === server.kind && local.raw.trim() === server.raw.trim()) continue;
      changed.push({
        index,
        kind: local.kind === server.kind ? local.kind : `${local.kind} → ${server.kind}`,
        local: preview(local),
        server: preview(server),
        localChars: charCount(local.raw),
        serverChars: charCount(server.raw),
      });
    }
  }

  return {
    comparable,
    localBlocks: localUnits.length,
    serverBlocks: serverUnits.length,
    localChars: charCount(localContent),
    serverChars: charCount(serverContent),
    changed,
  };
}

/**
 * 把勾选的单元替换成服务端版本，返回合并后的 content（null = 无法块级合并）。
 *
 * 从后往前替换，保证前面单元的 start/end 在替换后仍然有效；其余单元
 * （包括段间空白）原样保留，避免"合并一次把排版也重排了"。
 */
export function mergeConflictBlocks(
  localContent: string,
  serverContent: string,
  adoptFromServer: readonly number[],
): string | null {
  const localUnits = conflictUnits(localContent);
  const serverUnits = conflictUnits(serverContent);
  if (localUnits.length !== serverUnits.length || localUnits.length === 0) return null;

  const chosen = [...new Set(adoptFromServer)]
    .filter((index) => Number.isInteger(index) && index >= 0 && index < localUnits.length)
    .sort((a, b) => b - a);

  let merged = localContent;
  for (const index of chosen) {
    const local = localUnits[index]!;
    const server = serverUnits[index]!;
    merged = `${merged.slice(0, local.start)}${server.raw}${merged.slice(local.end)}`;
  }
  return merged;
}
