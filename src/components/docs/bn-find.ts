import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

import {
  findMatchesInSegments,
  type FindMatch,
  type TextSegment,
} from "@/lib/documents/find-text";

/**
 * 富文本查找的 ProseMirror 装饰层（D2）。
 *
 * 为什么用 decoration 而不是改 DOM：BlockNote/ProseMirror 会在每次输入后
 * 重建内容 DOM，手动加的 `<mark>` 会被抹掉；decoration 是文档状态的一部分，
 * 与编辑器生命周期一致。命中**不写进文档**，所以不会污染 markdown、不产生
 * 撤销记录——只有"替换"才会走事务进撤销栈。
 *
 * 查找按文本块（textblock）拼接 inline 文本：`Hello **world**` 被 ProseMirror
 * 拆成多个 text 节点，按节点单独搜会漏掉跨样式的短语。
 */

export interface FindPluginState {
  query: string;
  caseSensitive: boolean;
  matches: FindMatch[];
  /** 当前命中的下标（-1 = 没有命中）。 */
  active: number;
}

const INITIAL: FindPluginState = {
  query: "",
  caseSensitive: false,
  matches: [],
  active: -1,
};

export const findPluginKey = new PluginKey<FindPluginState>("loomDocFind");

/**
 * 扫描整篇文档，按文本块收集命中。
 *
 * 位置换算：textblock 的 `pos` 是节点起始位置，内容从 `pos + 1` 开始；
 * `node.forEach` 的 `offset` 是子节点相对内容起点的偏移。
 */
export function collectFindMatches(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
): FindMatch[] {
  if (!query) return [];
  const matches: FindMatch[] = [];

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;

    let text = "";
    const segments: TextSegment[] = [];
    node.forEach((child, offset) => {
      if (child.isText && child.text) {
        segments.push({
          start: text.length,
          end: text.length + child.text.length,
          pmStart: pos + 1 + offset,
        });
        text += child.text;
      } else if (child.type.name === "hardBreak") {
        segments.push({
          start: text.length,
          end: text.length + 1,
          pmStart: pos + 1 + offset,
        });
        text += "\n";
      }
      // 其它内联原子（mention / 图片等）没有稳定可映射的文本，跳过：
      // 跨越它们的命中会被 mapTextRange 过滤掉，宁可不跳也不给错位置。
    });

    if (text) matches.push(...findMatchesInSegments(text, segments, query, caseSensitive));
    return false; // textblock 内部已手动遍历完
  });

  return matches;
}

export const findPlugin = new Plugin<FindPluginState>({
  key: findPluginKey,
  state: {
    init: () => INITIAL,
    apply(tr, value) {
      const meta = tr.getMeta(findPluginKey) as Partial<FindPluginState> | undefined;
      return meta ? { ...value, ...meta } : value;
    },
  },
  props: {
    decorations(state) {
      const value = findPluginKey.getState(state);
      if (!value || value.matches.length === 0) return null;
      const decorations = value.matches.map((match, index) =>
        Decoration.inline(match.from, match.to, {
          class: index === value.active ? "doc-find-hit is-active" : "doc-find-hit",
        }),
      );
      return DecorationSet.create(state.doc, decorations);
    },
  },
});

/** 把最新查找状态写进编辑器（不产生文档变更，只更新 decoration）。 */
export function writeFindState(view: EditorView, patch: Partial<FindPluginState>): void {
  view.dispatch(view.state.tr.setMeta(findPluginKey, patch));
}

/** 把选区移到某个命中并滚进视口（不抢焦点：焦点留在查找输入框）。 */
export function selectFindMatch(view: EditorView, match: FindMatch): void {
  if (match.from >= view.state.doc.content.size) return;
  const selection = TextSelection.create(view.state.doc, match.from, Math.min(match.to, view.state.doc.content.size));
  view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
}
