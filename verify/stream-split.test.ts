/**
 * 流式 markdown 切段的纯函数自检。
 *
 *   npx vitest run verify/stream-split.test.ts
 *
 * 守的是"切错比不切更糟"这条底线：
 *   1. 短文本不切（切了更慢，也看不出收益）
 *   2. 长文本切在最后一个段落边界，tail 不含前导换行
 *   3. 未闭合代码块里不切；成对围栏可以切
 *   4. tail 全是空白时不切
 */
import { check } from "./_harness";
import { findSegmentBoundary, SPLIT_MIN_HEAD } from "../src/lib/chat/stream-split";

/** 一段够长的正文：确保 head 通过长度门槛。 */
const LONG = "甲".repeat(SPLIT_MIN_HEAD + 80);
const TAIL = "乙".repeat(50);

{
  const source = "短文本\n\n再一段";
  check(
    "短文本不切（head 低于门槛）",
    findSegmentBoundary(source) === -1,
    `cut=${findSegmentBoundary(source)}`,
  );
}

{
  const source = `${LONG}\n\n${TAIL}`;
  const cut = findSegmentBoundary(source);
  check(
    "长文本切在段落边界，tail 就是最后一段",
    cut > 0 && source.slice(cut) === TAIL,
    `cut=${cut} tail=${JSON.stringify(cut > 0 ? source.slice(cut, cut + 8) : null)}`,
  );
  check(
    "head 把段落间的空行留在自己尾部（对渲染无影响）",
    cut > 0 && source.slice(cut - 2, cut) === "\n\n",
    `head 尾部=${cut > 0 ? JSON.stringify(source.slice(cut - 3, cut)) : "无"}`,
  );
}

{
  // 空行落在未闭合的 ```ts 里：切了会把一半代码交给纯文本。
  const source = `${LONG}\n\`\`\`ts\nconst a = 1;\n\n${TAIL}`;
  check(
    "未闭合代码块内不切",
    findSegmentBoundary(source) === -1,
    `cut=${findSegmentBoundary(source)}`,
  );
}

{
  // 围栏成对（闭合），空行在围栏之外：可以切。
  const source = `${LONG}\n\`\`\`ts\nconst a = 1;\n\`\`\`\n\n${TAIL}`;
  const cut = findSegmentBoundary(source);
  check(
    "成对围栏之后的空行可以切",
    cut > 0 && source.slice(cut) === TAIL,
    `cut=${cut}`,
  );
}

{
  const source = `${LONG}\n\n   `;
  check(
    "tail 全是空白时不切",
    findSegmentBoundary(source) === -1,
    `cut=${findSegmentBoundary(source)}`,
  );
}

{
  const middle = "丙".repeat(SPLIT_MIN_HEAD);
  const source = `${LONG}\n\n${middle}\n\n${TAIL}`;
  const cut = findSegmentBoundary(source);
  check(
    "多个空行时取最后一个可切点",
    cut > 0 && source.slice(cut) === TAIL,
    `cut=${cut} 期望 tail=${JSON.stringify(TAIL.slice(0, 6))}`,
  );
}

{
  const source = "没有空行的长段落" + "丁".repeat(SPLIT_MIN_HEAD * 2);
  check(
    "没有任何空行时不切",
    findSegmentBoundary(source) === -1,
    `cut=${findSegmentBoundary(source)}`,
  );
}
