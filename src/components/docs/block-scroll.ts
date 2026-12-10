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
  const list =
    editing.length > 0
      ? editing
      : Array.from(
          document.querySelectorAll<HTMLElement>(
            "[data-doc-block] :is(h1, h2, h3, h4, h5, h6)",
          ),
        );
  // 空标题不会进入大纲（buildOutline 跳过），这里同步过滤，避免索引错位。
  return list.filter((el) => (el.textContent ?? "").trim().length > 0);
}

/**
 * 离当前元素最近的滚动容器（阅读页是 AppShell 右侧内容列）。
 *
 * 大纲高亮要监听"哪个容器在滚"，只挂 window 在自定义滚动容器里收不到事件。
 * 找不到时返回 null，调用方退回 window。
 */
export function scrollableAncestor(start: Element | null): HTMLElement | null {
  let node = start?.parentElement ?? null;
  while (node && node !== document.body) {
    const overflowY = getComputedStyle(node).overflowY;
    if (/(auto|scroll|overlay)/.test(overflowY)) return node as HTMLElement;
    node = node.parentElement;
  }
  return null;
}

/**
 * 阅读线：标题越过这条线就算「当前章节」。
 *
 * 只贴着工具条下沿会"迟"：标题被吸顶工具条吞掉时才切换，用户正在读的
 * 下一节已经露在正文里，左栏却还停在上一节。这里取工具条下沿与视口
 * 上部 30% 的较大者——切换时标题仍在视野里清晰可见，又不会像"刚露头
 * 就抢"那样提前。
 */
export function readingLineOffset(): number {
  const toolbar = document.querySelector<HTMLElement>("[data-doc-toolbar]");
  // `--doc-sticky-top` 定义在阅读外壳（main）上，需从工具条继承取值；
  // documentElement 上取不到，只在没有工具条时兜底。
  const stickyOwner = toolbar ?? document.documentElement;
  const sticky =
    parseFloat(getComputedStyle(stickyOwner).getPropertyValue("--doc-sticky-top")) || 73;
  const toolbarBottom = sticky + (toolbar?.offsetHeight ?? 40) + 8;
  const scroller = scrollableAncestor(
    document.querySelector(".blocknote-doc") ?? document.querySelector("main"),
  );
  const viewport = scroller?.clientHeight ?? window.innerHeight;
  return Math.max(toolbarBottom, Math.round(viewport * 0.3));
}

/**
 * 滚到大纲里的第 index 个标题并轻闪。
 *
 * 与评论跳转不同：目录跳转把标题停在阅读线上，正文从标题下方开始——
 * 既不会被吸顶工具条挡住，滚动监听也能立刻把这一节判定为当前章节。
 */
export function scrollToHeading(index: number): void {
  const el = headingElements()[index];
  if (!el) {
    document
      .querySelector(".blocknote-doc, [data-doc-block]")
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
    return;
  }
  const previous = el.style.scrollMarginTop;
  el.style.scrollMarginTop = `${readingLineOffset()}px`;
  el.scrollIntoView({ block: "start", behavior: "smooth" });
  // 平滑滚动的目标位置在调用时已确定，恢复内联值不影响本次动画；
  // 留到下个事件循环再恢复，避免个别浏览器把 margin 带进滚动计算。
  window.setTimeout(() => {
    el.style.scrollMarginTop = previous;
  }, 0);
  flash(el, "none");
}

/** 统一的"滚过来"反馈：居中 + `comment-flash` 描边（1.4s 后自动移除）。 */
function flash(el: HTMLElement, scroll: "center" | "none" = "center"): void {
  if (scroll === "center") el.scrollIntoView({ block: "center", behavior: "smooth" });
  el.classList.remove("comment-flash");
  // 强制回流，让连续点击同一目标也能重播动画。
  void el.offsetWidth;
  el.classList.add("comment-flash");
  window.setTimeout(() => el.classList.remove("comment-flash"), 1400);
}
