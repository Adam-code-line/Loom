import { scanBlockSpans } from "@/lib/chat/blocks-parser";
import {
  blockHash,
  blockHintFor,
  hintMatches,
  matchSpanSeqForBlock,
  normalizeAnchorText,
} from "@/lib/documents/comment-anchor";
import {
  applyMentionPick,
  detectMentionQuery,
} from "@/lib/documents/comment-input";

import { check } from "./_harness";

/**
 * 快捷评论的两个纯函数层（§5.1 飞书/语雀形态 + §十一-3 @ 弹选人）：
 *
 *   1. `matchSpanSeqForBlock`：BlockNote 编辑面悬停块 → span 对位。
 *      BlockNote 没有 span 下标概念，块先经 bnBlocksToDoc([block]) 还原成
 *      markdown 才进这里；对不上返回 null，评论降级整篇，不错挂。
 *      ⚠️ span 粒度是"围栏为界的大段"（空行不切分 markdown，见
 *      verify/doc-comments.test.ts 的既有事实）——纯 markdown 文档里
 *      各段落都对位到同一个 span，这是当前锚点模型的事实，测试按它锁。
 *   2. `detectMentionQuery` / `applyMentionPick`：评论输入框打 @ 的触发
 *      与写回。候选人口径在服务端（owner + 授权协作者），这里只管触发词。
 */

/* ── 1. 悬停块 → span 对位 ───────────────────────────────────── */

const DOC = [
  "## 项目背景",
  "",
  "这是一个长段落，讲项目的来龙去脉。",
  "",
  '```chart\n{ "chartType": "bar", "data": [] }\n```',
  "",
  "结尾段落。",
].join("\n");

const spanRaws = scanBlockSpans(DOC).map((s) => s.raw);

check(
  "span 以围栏为界（空行不切分）：标题+段落是一个 span，共 3 个",
  spanRaws.length === 3,
);

check(
  "标题块对位到所在 markdown span（包含匹配，非精确）",
  matchSpanSeqForBlock("## 项目背景", spanRaws) === 0,
);

check(
  "正文段落对位到所在 markdown span",
  matchSpanSeqForBlock("这是一个长段落，讲项目的来龙去脉。", spanRaws) === 0,
);

check(
  "围栏块按原文精确对位",
  matchSpanSeqForBlock(
    '```chart\n{ "chartType": "bar", "data": [] }\n```',
    spanRaws,
  ) === 1,
);

check(
  "围栏后的段落对位到自己的 span",
  matchSpanSeqForBlock("结尾段落。", spanRaws) === 2,
);

check(
  "列表项对位到所在列表 span（列表 span 到围栏为止）",
  (() => {
    const listDoc =
      "- 第一条待办\n- 第二条待办\n- 第三条待办\n\n```chart\n{ \"chartType\": \"bar\", \"data\": [] }\n```";
    const raws = scanBlockSpans(listDoc).map((s) => s.raw);
    if (raws.length !== 2) return false;
    return (
      matchSpanSeqForBlock("- 第二条待办", raws) === 0 &&
      // BlockNote lossy 输出不带列表符号的形态也能对位
      matchSpanSeqForBlock("第三条待办", raws) === 0
    );
  })(),
);

check(
  "转义差异不影响对位（lossy 序列化会加 \\*）",
  matchSpanSeqForBlock("重点*加粗*场景", ["重点\\*加粗\\*场景"]) === 0,
);

check(
  "对不上的文本返回 null（降级整篇评论，不错挂）",
  matchSpanSeqForBlock("完全不存在的段落", spanRaws) === null,
);

check("空文本返回 null", matchSpanSeqForBlock("", spanRaws) === null);

check("空 span 序列返回 null", matchSpanSeqForBlock("任意", []) === null);

check(
  "对位 seq 与 hash 锚点同源（seq 处 hash 可直接进锚点三元组）",
  (() => {
    const seq = matchSpanSeqForBlock("结尾段落。", spanRaws);
    return seq !== null && typeof blockHash(spanRaws[seq]) === "string";
  })(),
);

/* ── 1.5 旁注行展示位置线索（blockHint）───────────────────── */

// 纯 markdown 文档各段落同属一个 span（上面锁过的事实）：锚点三元组只
// 精确到 span，旁注行想挂对段落必须靠 hint（发表时的归一化块文本）。
const paraA = "这是第一个段落，讲某件事。";
const paraB = "这是第二个段落，讲另一件事。";
const hintA = blockHintFor(paraA);

check("hint = 归一化块文本（去空白小写）", hintA === normalizeAnchorText(paraA));
check("归一化去转义与空白（BlockNote 序列化差异不影响 hint 比对）", (() => {
  // 发表与展示两侧都过 normalizeAnchorText：`\*`（转义的星号字面量）
  // 去掉反斜杠后两侧一致，多空白压平——同一块的不同序列化形态对得上。
  return normalizeAnchorText("讲\\*重点\\*的  段落") === normalizeAnchorText("讲*重点*的段落");
})());
check("同 span 里的另一段对不上（hint 挂对块的关键）", !hintMatches(hintA!, normalizeAnchorText(paraB)));
check("hint 被截断（>200 字长块）时块包含 hint 仍可对上", (() => {
  const long = "很长的段落".repeat(60); // 300 字
  const hint = blockHintFor(long)!;
  return hint.length === 200 && hintMatches(hint, normalizeAnchorText(long));
})());
check("同 span 短列表项互为子串时不误配（hint 太短宁缺毋滥）", (() => {
  // hint 只有 3 个字（< 12 下限），即使被别的块包含也不算命中
  return !hintMatches(blockHintFor("短段落")!, normalizeAnchorText("短段落啊"));
})());
check("空块没有位置线索（undefined）", blockHintFor("") === undefined);

/* ── 2. @ 触发检测 ───────────────────────────────────────────── */

check("光标紧跟 @ 触发（query 为空）", (() => {
  const hit = detectMentionQuery("你好 @", 5);
  return hit !== null && hit.start === 4 && hit.query === "";
})());

check("行中 @ 后打字进查询词（start 指向 @）", (() => {
  const hit = detectMentionQuery("让 @张三来看", 7);
  return hit !== null && hit.query === "张三来看" && hit.start === 2;
})());

check("行首 @ 触发", (() => {
  const hit = detectMentionQuery("@阿鲁", 3);
  return hit !== null && hit.start === 0 && hit.query === "阿鲁";
})());

check("中文后打 @ 也触发（中文没有空格，请@张三 是自然输入）", (() => {
  const hit = detectMentionQuery("请@张三", 5);
  return hit !== null && hit.start === 2 && hit.query === "张三";
})());

check("中文标点后打 @ 触发", (() => {
  const hit = detectMentionQuery("确认：@小李", 6);
  return hit !== null && hit.start === 3 && hit.query === "小李";
})());

check("邮箱 foo@bar.com 不触发（@ 前必须行首或空白）", detectMentionQuery("联系 foo@bar.com", 16) === null);

check("光标前没有 @ 不触发", detectMentionQuery("普通文本", 4) === null);

check("@ 之后的空白闭合触发词（弹层收起）", detectMentionQuery("@张三 请看", 8) === null);

check("连续两个 @ 不触发（第二个 @ 前不是空白）", detectMentionQuery("@@张", 3) === null);

check("超长查询词不触发（防失控长串拖着弹层）", detectMentionQuery(`@${"a".repeat(21)}`, 22) === null);

/* ── 3. 选中写回 ─────────────────────────────────────────────── */

check("选中人替换 @query 并尾随空格", (() => {
  const hit = detectMentionQuery("让 @张", 4);
  if (!hit) return false;
  const { value, caret } = applyMentionPick("让 @张", hit, "张三丰");
  return value === "让 @张三丰 " && caret === 7;
})());

check("选中后触发词闭合（尾随空格使 detect 返回 null）", (() => {
  const hit = detectMentionQuery("@张", 2);
  if (!hit) return false;
  const { value, caret } = applyMentionPick("@张", hit, "张三");
  return detectMentionQuery(value, caret) === null;
})());

check("行首选中写回正确", (() => {
  const hit = detectMentionQuery("@鲁", 2);
  if (!hit) return false;
  const { value } = applyMentionPick("@鲁", hit, "鲁姆");
  return value === "@鲁姆 ";
})());

check("@ 后已有空格时不补双空格、后续文本保留", (() => {
  const hit = detectMentionQuery("请 @王 确认", 4);
  if (!hit) return false;
  const { value, caret } = applyMentionPick("请 @王 确认", hit, "王小明");
  return value === "请 @王小明 确认" && caret === 7;
})());
