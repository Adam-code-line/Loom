/**
 * 对话里「块编辑 / 追问」面板的并排布局判据（2026-12-25 修复）。
 *
 * 并排布局的几何（`ChatBlock` / `MessageBubble` 的动作行）：
 *   - 气泡整体左移 `列宽/2 + 间距/2`（CSS：`translate-x-[calc(-50%_-_0.75rem)]`），
 *     与右侧同宽面板视觉对称；
 *   - 面板贴在块的右侧：`left-full + ml-6`，宽度 = `w-full`（= 列宽）。
 *
 * 设列宽 w、聊天区可用宽 a（`<main>` 的 clientWidth 减去左右内边距），
 * 两条"不裁切"约束化简后是同一条：
 *   - 左缘：a/2 - w/2 ≥ w/2 + 12 → a ≥ 2w + 24
 *   - 右缘：a ≥ w + 2·(24 + w − (w/2 + 12)) → a ≥ 2w + 24
 * 即 `a ≥ 2w + 24`。
 *
 * 为什么必须实测而不是视口断点：侧栏展开时聊天区只有 ~1340px（96rem 视口下
 * 也放不下 2×768 + 24），而 `main` 又是 `overflow-x: clip`——固定 `-42%`
 * 位移会把正文左半截裁掉，`left-full` 面板的右半边也被裁掉（用户看到的正是
 * 「正文半截 + 面板半截」）。所以判据挂在滚动容器的实测宽度上，不够就回退
 * 成覆盖式浮层。
 */

/** 与 `MessageList` 的 `max-w-3xl` 同源：对话内容列的最大宽度（px）。 */
export const CHAT_CONTENT_MAX_WIDTH = 768;

/** `<main>` 的 `px-4`：内容列可用宽度 = clientWidth − 这个值（px）。 */
export const CHAT_MAIN_PADDING_X = 32;

/** 面板与气泡之间的间距（`ml-6`，px）。 */
export const ASIDE_GAP = 24;

/**
 * 聊天区（滚动容器 clientWidth）够不够「气泡 + 等宽面板」并排。
 * false 时调用方应回退成覆盖式浮层（`right-0 top-9`）。
 */
export function canPlaceAsideBeside(mainWidth: number): boolean {
  const available = mainWidth - CHAT_MAIN_PADDING_X;
  if (available <= 0) return false;
  const column = Math.min(CHAT_CONTENT_MAX_WIDTH, available);
  return available >= column * 2 + ASIDE_GAP;
}
