/**
 * 文档内"滚到某处 + 轻闪"的共享 DOM 工具。
 *
 * 评论跳转（DocComments）与大纲跳转（DocOutline）是同一件事：找到目标
 * 元素、滚到视口中间、叠一圈 brand 描边告诉用户"到了"。此前这段逻辑
 * 长在 DocComments 里，新增大纲时再抄一份就会漂移（选择器/动画时长）。
 *
 * 两种渲染面的 DOM 约定（与渲染器实现绑定，改渲染器要一起改）：
 *   - 编辑态：BlockNote 的 `.bn-block-outer[data-id]`（顶层块）；
 *   - 只读态：DocBlock 的 `[data-doc-block]`。
 * 标题在两种面里都能用同一组选择器找到（BN 的 heading 内容节点 / 只读
 * markdown 的 h1–h6）。
 */

/** 只读态优先，其次 BlockNote 编辑态；返回文档顺序的顶层块元素。 */
export function blockElements(): HTMLElement[] {
  const readonly = Array.from(document.querySelectorAll<HTMLElement>("[data-doc-block]"));
  if (readonly.length > 0) return readonly;

  const topLevel = Array.from(
    document.querySelectorAll<HTMLElement>(
      ".blocknote-doc .bn-editor > .bn-block-group > .bn-block-outer",
    ),
  );
  if (topLevel.length > 0) return topLevel;

  return Array.from(
    document.querySelectorAll<HTMLElement>(".blocknote-doc .bn-block-outer[data-id]"),
  ).filter((el) => !el.parentElement?.closest(".bn-block-outer"));
}

/** 滚到第 seq 个顶层块并轻闪；对不上时至少回到正文开头。 */
export function scrollToBlock(seq: number): void {
  const el = blockElements()[seq];
  if (!el) {
    document
      .querySelector(".blocknote-doc, [data-doc-block]")
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
    return;
  }
  flash(el);
}

/** 滚到指定元素并轻闪（新块级评论按块指纹/引文定位用）。 */
export function scrollToElement(el: HTMLElement): void {
  flash(el);
}

/** 文档顺序的标题元素（编辑态 / 只读态同一套口径）。 */
export function headingElements(): HTMLElement[] {
  const editing = Array.from(
    document.querySelectorAll<HTMLElement>('.blocknote-doc [data-content-type="heading"]'),
  );
  if (editing.length > 0) return editing;
  return Array.from(
    document.querySelectorAll<HTMLElement>(
      "[data-doc-block] :is(h1, h2, h3, h4, h5, h6)",
    ),
  );
}

/** 滚到大纲里的第 index 个标题并轻闪。 */
export function scrollToHeading(index: number): void {
  const el = headingElements()[index];
  if (el) {
    flash(el);
    return;
  }
  document
    .querySelector(".blocknote-doc, [data-doc-block]")
    ?.scrollIntoView({ block: "start", behavior: "smooth" });
}

/** 统一的"滚过来"反馈：居中 + `comment-flash` 描边（1.4s 后自动移除）。 */
function flash(el: HTMLElement): void {
  el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.remove("comment-flash");
  // 强制回流，让连续点击同一目标也能重播动画。
  void el.offsetWidth;
  el.classList.add("comment-flash");
  window.setTimeout(() => el.classList.remove("comment-flash"), 1400);
}
