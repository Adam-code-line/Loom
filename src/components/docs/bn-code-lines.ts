import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

/**
 * 编辑面代码块行号（D4）。
 *
 * BlockNote 的 codeBlock 是**纯文本 textblock**：换行是文本里的 `\n`，
 * 不是逐行 DOM。因此不能用 CSS counter，改用 ProseMirror widget：在每个
 * 逻辑行的起点插一个不可编辑、不可选中的 `.code-line-no`。widget 不属于
 * 文档，所以：
 *   - 不会写进 markdown；
 *   - 复制代码时不会被带上；
 *   - 撤销栈里没有多余步骤。
 *
 * 行号是否可见由 `<html data-code-line-numbers>` 决定（CSS `display:none`）；
 * 插件始终挂载，避免偏好切换时重配编辑器状态。
 */
export const codeLineNumbersKey = new PluginKey<boolean>("loomCodeLineNumbers");

export const codeLineNumbersPlugin = new Plugin<boolean>({
  key: codeLineNumbersKey,
  state: {
    init: () => true,
    apply: (_tr, value) => value,
  },
  props: {
    decorations(state) {
      const decorations: Decoration[] = [];

      state.doc.descendants((node, pos) => {
        if (node.type.name !== "codeBlock") return true;
        if (typeof node.textContent !== "string") return false;

        const text = node.textContent;
        // 第一行起点；之后每个 \n 的下一个字符是下一行起点。
        const starts = [pos + 1];
        for (let index = 0; index < text.length; index += 1) {
          if (text[index] === "\n") starts.push(pos + 2 + index);
        }

        for (const [lineIndex, start] of starts.entries()) {
          decorations.push(
            Decoration.widget(
              start,
              () => {
                const element = document.createElement("span");
                element.className = "code-line-no";
                element.setAttribute("aria-hidden", "true");
                element.textContent = String(lineIndex + 1);
                return element;
              },
              // 位置或行号变化时 key 变化 → 重建 widget，避免行插入后数字滞留。
              { side: -1, key: `code-line-${start}-${lineIndex + 1}` },
            ),
          );
        }

        return false; // codeBlock 是叶子 textblock，不再深入
      });

      return decorations.length > 0 ? DecorationSet.create(state.doc, decorations) : null;
    },
  },
});
