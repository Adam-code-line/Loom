import { parseBlocks } from "../src/lib/chat/blocks-parser";

const FENCE_RE = /```([a-zA-Z][a-zA-Z0-9_-]*)[^\n]*\n([\s\S]*?)```/g;
const half = '好的：\n```chart\n{"kind":"cha';
const full =
  '好的：\n```chart\n{"kind":"chart","chartType":"line","title":"T","data":[{"m":"1月","v":10}],"xKey":"m","yKeys":["v"]}\n```\n完成';

FENCE_RE.lastIndex = 0;
console.log("未闭合:", FENCE_RE.exec(half));
FENCE_RE.lastIndex = 0;
const m = FENCE_RE.exec(full);
console.log("已闭合:", m && { kind: m[1], index: m.index, body: m[2].trim() });

console.log("\n--- 逐帧 ---");
const marks = [8, 30, 100, 150, 200, 250, full.length];
for (let i = 1; i <= full.length; i++) {
  const f = full.slice(0, i);
  if (!marks.includes(i)) continue;
  const blocks = parseBlocks(f, { pending: true });
  console.log(
    `帧${String(i).padStart(3)} (…${JSON.stringify(f.slice(-6))}) →`,
    blocks.map((b) =>
      b.kind === "pending"
        ? `pending[${b.id} 收到${b.received}字]`
        : b.kind === "markdown"
          ? `markdown[${b.id}]`
          : `${b.kind}[${b.id}]`,
    ),
  );
}

console.log("\n--- 缓存 ---");
const a = parseBlocks(full, { pending: true });
const b = parseBlocks(full, { pending: true });
console.log("两次解析同一内容，chart 块是否同一对象:", a[1] === b[1]);
console.log("末尾 markdown 是否同一对象:", a[2] === b[2]);
