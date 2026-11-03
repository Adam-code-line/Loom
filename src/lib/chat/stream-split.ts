/**
 * 流式 markdown 的"已完成段 / 正在写段"切分。
 *
 * 为什么要切：`react-markdown` 每次拿到新 source 都要整段走 unified 解析
 * （micromark → mdast → hast → React elements）。流式时 source 每帧都在长，
 * 这段解析就被按秒重复几十遍，而其中绝大多数内容早就不变了。
 *
 * 切完之后，前段交给 memo 的组件（内容不变 → 整棵子树跳过，连解析都不跑），
 * 后段只做纯文本渲染（每帧改一个文本节点）。于是"每帧全量解析"变成
 * "每跨一个段落边界才解析一次"。
 *
 * 这里只负责找切点，是纯函数，便于单测（`verify/stream-split.test.ts`）。
 * 渲染层的取舍与代价见 `src/lib/chat/markdown.tsx` 的注释。
 */

/**
 * 至少这么多字才值得切。
 *
 * 切段本身有一次 `slice` + 围栏计数的开销，短文本（一两百字）切了反而更慢，
 * 也看不出收益。320 ≈ 三四个自然段。
 */
export const SPLIT_MIN_HEAD = 320;

/**
 * 返回尾段在 source 里的起始下标；`-1` 表示不值得/不能切。
 *
 * 规则尽量保守，宁可少切也不切错：
 *   1. 只认 `\n\n`（段落边界），不在句子中间切；
 *   2. head 至少 `SPLIT_MIN_HEAD` 字；
 *   3. head 里的 ``` 必须成对——奇数说明这个空行落在未闭合的代码块里，
 *      切在代码块中间会把一半代码交给纯文本渲染，`done` 后还要跳一下。
 *
 * 已知的保守代价：列表 / 引用 / 表格跨空行时仍可能被切开（loose list、
 * 连续引用的两段其实是同一个 blockquote）。切错的表现只是"过程排版降级"，
 * 定稿后恢复，不影响内容正确性——这是有意的取舍。
 */
export function findSegmentBoundary(source: string): number {
  let at = source.lastIndexOf("\n\n");
  while (at > 0) {
    const head = source.slice(0, at);
    const tail = source.slice(at + 2);
    if (tail.trim() && head.trim().length >= SPLIT_MIN_HEAD) {
      const fences = head.match(/```/g)?.length ?? 0;
      if (fences % 2 === 0) return at + 2;
    }
    at = source.lastIndexOf("\n\n", at - 1);
  }
  return -1;
}
