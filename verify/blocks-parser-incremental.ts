/**
 * 验证 blocks-parser 的"增量解析"行为（无需浏览器，直接 `pnpm verify:blocks`）。
 *
 * 检查三件事：
 *   1. 块 id 跨帧稳定（流式逐字符追加 300+ 帧，id 集合不应增长）
 *   2. 已定型的块复用同一对象引用（这是 React.memo 能命中的前提）
 *   3. 围栏解析开销：有缓存 vs 每帧重解析
 *
 * 这是一个临时起意写的验证脚本，不是单元测试——保留在这里是为了方便复盘/回归验证。
 * 真正的行为变更请以 src 下的实现与注释为准。
 */

import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { BlockSchema } from "../src/lib/chat/blocks-schema";

const fence = (t: string) =>
  `\`\`\`chart\n{"kind":"chart","id":"ignored","chartType":"line","title":"${t}","data":[{"m":"1月","v":10},{"m":"2月","v":20}],"xKey":"m","yKeys":["v"]}\n\`\`\``;
const full = `开头说明。\n${fence("图一")}\n中间说明\n${fence("图二")}\n结尾说明`;

// 模拟流式：逐字符追加
let acc = "";
const frames: string[] = [];
for (const ch of full) {
  acc += ch;
  frames.push(acc);
}

let failed = 0;
function check(label: string, ok: boolean, extra = "") {
  if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${extra ? `  ${extra}` : ""}`);
}

// ── 1. id 跨帧稳定 ──────────────────────────────────────────────
const idsPerFrame = frames.map((f) =>
  parseBlocks(f, { pending: true }).map((b) => b.id),
);
const chartIds = new Set(
  idsPerFrame.flat().filter((i) => i.startsWith("blk_chart_")),
);
const mdIds = new Set(idsPerFrame.flat().filter((i) => i.startsWith("blk_md_")));
console.log(`帧数: ${frames.length}`);
check("chart 块 id 只有 2 个", chartIds.size === 2, [...chartIds].join(", "));
check("markdown 块 id 只有 3 个", mdIds.size === 3, [...mdIds].sort().join(", "));

// ── 2. 定型块引用复用 ───────────────────────────────────────────
const a = parseBlocks(full, { pending: true });
const b = parseBlocks(full, { pending: true });
check(
  "同内容解析两次 → 块引用全部复用",
  a.every((blk, i) => blk === b[i]),
);

const before = parseBlocks(acc.slice(0, -1), { pending: true });
const after = parseBlocks(acc, { pending: true });
check(
  "增长一帧后，前面的块引用保持不变",
  before.slice(0, -1).every((blk, i) => blk === after[i]),
);
check("增长一帧后，末尾块换新对象", before.at(-1) !== after.at(-1));

// ── 3. 围栏解析开销 ─────────────────────────────────────────────
const body = fence("基准").split("\n")[1];
const N = 2000;
const t0 = process.hrtime.bigint();
for (let i = 0; i < N; i++) {
  const json = JSON.parse(body) as Record<string, unknown>;
  json.kind = "chart";
  json.id = "x";
  BlockSchema.safeParse(json);
}
const perParse = Number(process.hrtime.bigint() - t0) / 1e6 / N;
const fenceCount = 2;
console.log(
  `\n单次围栏解析（JSON.parse + Zod）: ${perParse.toFixed(4)} ms\n` +
    `本例 ${frames.length} 帧 × ${fenceCount} 个围栏：` +
    `每帧重解析 ≈ ${(perParse * frames.length * fenceCount).toFixed(1)} ms，` +
    `走缓存 ≈ ${(perParse * fenceCount).toFixed(2)} ms`,
);

console.log(failed === 0 ? "\n全部通过" : `\n${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
