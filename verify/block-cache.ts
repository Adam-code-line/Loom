/**
 * 块解析缓存的行为自检（纯函数，不需要浏览器 / 数据库）。
 *
 *   npx tsx verify/block-cache.ts
 *
 * 覆盖：
 *   1. 按消息分桶：解析别的消息不会挤掉本条已定型的块
 *      （否则就地编辑后，整条消息里没改的那些块也要重新解析一遍）
 *   2. 淘汰是"删最旧一批"而不是 clear 全清：触顶之后刚写入的条目仍在
 *      （全清会让正在流式的那条消息在同一帧集体 miss）
 *
 * 另外有一组**对照组**（不传 messageId 时确实会被挤掉），用来证明第 1 条
 * 断言真的能测出分桶的效果，而不是恒真。
 *
 * 机制说明与改动理由见 docs/block-cache.md。
 */
import { parseBlocks } from "../src/lib/chat/blocks-parser";

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  if (!ok) failed += 1;
  const tag = ok ? "PASS" : "FAIL";
  console.log(`${tag}  ${name}${detail ? `  ${detail}` : ""}`);
}

const fence = (title: string) =>
  `\`\`\`chart\n{"kind":"chart","id":"ignored","chartType":"line","title":"${title}","data":[{"m":"1月","v":10}],"xKey":"m","yKeys":["v"]}\n\`\`\``;

// ── 1. 按消息分桶 ──────────────────────────────────────────────
// 两条消息内容不同、但块的起始偏移相同（前缀都是两个汉字 + 空行）——
// 这正是"偏移只在消息内唯一"会撞车的情形。
const A = "你好\n\n" + fence("A");
const B = "好的\n\n" + fence("B");

const a1 = parseBlocks(A, { messageId: "msg-a" });
const b1 = parseBlocks(B, { messageId: "msg-b" });
const a2 = parseBlocks(A, { messageId: "msg-a" });

check("两条消息的块各自独立", a1[0] !== b1[0]);
check("中间解析了别的消息，本条仍命中缓存", a1[0] === a2[0] && a1[1] === a2[1]);

// 对照组：不传 messageId（退化进公共桶）时应当被后来的消息挤掉
const x1 = parseBlocks(A);
parseBlocks(B);
const x2 = parseBlocks(A);
check("对照组：不传 messageId 时会被挤掉", x1[0] !== x2[0]);

// ── 2. 淘汰策略 ────────────────────────────────────────────────
// 连写 301 条偏移各不相同的消息，必然触顶（上限 300）。
// 若实现是 clear 全清，第 299 条早被清掉；只淘汰最旧一批则它仍在。
const content = (i: number) => "x".repeat(i) + "\n\n" + fence(`t${i}`);
let saved: unknown = null;
for (let i = 0; i < 301; i += 1) {
  const blocks = parseBlocks(content(i), { messageId: "bulk" });
  if (i === 299) saved = blocks[blocks.length - 1];
}
const again = parseBlocks(content(299), { messageId: "bulk" });
check(
  "触顶后刚写入的条目仍在（clear 全清会让它 miss）",
  again[again.length - 1] === saved,
);

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
