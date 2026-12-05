import { readFileSync } from "node:fs";

import { parseBlocks, scanBlockSpans } from "@/lib/chat/blocks-parser";
import { blockHash } from "@/lib/documents/comment-anchor";
import { buildOutline } from "@/lib/documents/outline";

import { check } from "./_harness";

/**
 * D6 长文性能（docs/文档功能体验与扩展方案.md）。
 *
 * 这条测试不是跑分：它只保证"20 万字符的派生链不会变成秒级同步阻塞"，
 * 以及 DocEditor 确实把派生计算放进了 deferred 通道。
 *
 * 实测基线（pnpm doc:perf，Windows / Node 22）：
 *   200k 字符：scanBlockSpans 0.07ms / parseBlocks 0.08ms /
 *   blockHash(全部 span) 0.26ms / buildOutline 0.49ms。
 */

function makeDoc(targetChars: number): string {
  const parts: string[] = [];
  let size = 0;
  let index = 0;
  while (size < targetChars) {
    const block =
      index % 10 === 0
        ? `## 第 ${index} 节`
        : index % 7 === 0
          ? "```ts\nconst value = 1;\nconsole.log(value);\n```"
          : `第 ${index} 段：` + "长文基准段落，包含中文与 English words。".repeat(2);
    parts.push(block);
    size += block.length + 2;
    index += 1;
  }
  return parts.join("\n\n");
}

const big = makeDoc(200_000);
const started = performance.now();
const spans = scanBlockSpans(big);
parseBlocks(big, { messageId: "perf" });
for (const span of spans) blockHash(span.raw);
const outline = buildOutline(big);
const elapsed = performance.now() - started;

check("20 万字符仍能切出块与大纲", spans.length >= 1 && outline.length > 100);
check(`200k 字符派生链路 ${elapsed.toFixed(1)}ms < 100ms`, elapsed < 100);

const editor = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
check("块解析/锚点/大纲都走 deferred content", editor.includes("useDeferredValue(content)") &&
  editor.includes("parseBlocks(derivedContent") &&
  editor.includes("scanBlockSpans(derivedContent)") &&
  editor.includes("buildOutline(derivedContent)"));

check("基准脚本已登记到 package.json", readFileSync("package.json", "utf8").includes('"doc:perf": "tsx scripts/doc-perf.ts"'));
