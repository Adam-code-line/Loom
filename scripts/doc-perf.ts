/**
 * 长文派生性能基准（docs/文档功能体验与扩展方案.md D6）。
 *
 *   pnpm doc:perf
 *
 * 目的不是跑分，而是给"大纲/评论锚点/块解析"这三条 O(全文) 的派生链路
 * 留一条可复现的基线：改解析器或加新派生时，先看这里有没有退化。
 *
 * 只测纯函数（parseBlocks / scanBlockSpans / blockHash / buildOutline）。
 * BlockNote 的 markdown 往返需要完整 DOM，单独放在最后用 jsdom 尝试；
 * 环境不足时跳过，不让脚本本身失败。
 */

import { performance } from "node:perf_hooks";
import process from "node:process";

import { parseBlocks, scanBlockSpans } from "../src/lib/chat/blocks-parser";
import { blockHash } from "../src/lib/documents/comment-anchor";
import { buildOutline } from "../src/lib/documents/outline";

const SIZES = [10_000, 50_000, 200_000];
const ROUNDS = 5;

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
          : `第 ${index} 段：` +
            "这是一个用于长文基准测试的段落，包含一些中文、English words 和 123 数字。".repeat(2);
    parts.push(block);
    size += block.length + 2;
    index += 1;
  }
  return parts.join("\n\n");
}

interface Timing {
  label: string;
  avg: number;
  min: number;
  max: number;
}

function measure(label: string, fn: () => void): Timing {
  // 预热，避免把 JIT 编译算进第一轮。
  fn();
  const samples: number[] = [];
  for (let round = 0; round < ROUNDS; round += 1) {
    const started = performance.now();
    fn();
    samples.push(performance.now() - started);
  }
  const sum = samples.reduce((total, value) => total + value, 0);
  return {
    label,
    avg: sum / samples.length,
    min: Math.min(...samples),
    max: Math.max(...samples),
  };
}

function format(value: number): string {
  return `${value.toFixed(2)}ms`;
}

async function measureBlockNote(content: string): Promise<void> {
  try {
    // jsdom 没有随包类型声明；这里只是基准脚本，不必为它引入 @types。
    // @ts-expect-error -- jsdom 无内置 d.ts
    const { JSDOM } = await import("jsdom");
    const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost" });
    const globals = {
      window: dom.window,
      document: dom.window.document,
      navigator: dom.window.navigator,
      HTMLElement: dom.window.HTMLElement,
      Node: dom.window.Node,
      DOMParser: dom.window.DOMParser,
      MutationObserver: dom.window.MutationObserver,
      getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), 0),
      cancelAnimationFrame: (id: ReturnType<typeof setTimeout>) => clearTimeout(id),
      ResizeObserver: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    };
    for (const [name, value] of Object.entries(globals)) {
      try {
        Object.defineProperty(globalThis, name, {
          value,
          configurable: true,
          writable: true,
        });
      } catch {
        // 某些全局是只读 getter（如 navigator），已在 globals 里尽量补齐。
      }
    }

    const { getDocEditor, contentToBnBlocks, bnBlocksToDoc } = await import(
      "../src/lib/documents/blocknote-serialize"
    );
    const editor = getDocEditor();
    const blocks = contentToBnBlocks(editor, content);

    const toBlocks = measure("contentToBnBlocks（content → BN）", () => {
      contentToBnBlocks(editor, content);
    });
    const toMarkdown = measure("bnBlocksToDoc（BN → content）", () => {
      bnBlocksToDoc(editor, blocks);
    });
    console.log(
      `  ${toBlocks.label.padEnd(28)} avg ${format(toBlocks.avg)}  (min ${format(toBlocks.min)} / max ${format(toBlocks.max)})`,
    );
    console.log(
      `  ${toMarkdown.label.padEnd(28)} avg ${format(toMarkdown.avg)}  (min ${format(toMarkdown.min)} / max ${format(toMarkdown.max)})`,
    );
  } catch (error) {
    console.log(`  BlockNote 往返：跳过（${(error as Error).message.split("\n")[0]}）`);
  }
}

async function main(): Promise<void> {
  console.log(`长文派生基准（每项预热 1 次 + ${ROUNDS} 轮取平均）\n`);

  for (const size of SIZES) {
    const content = makeDoc(size);
    console.log(`— ${size.toLocaleString()} 字符 / ${(content.length / 1024).toFixed(1)}KB —`);

    const lines: Timing[] = [
      measure("scanBlockSpans", () => {
        scanBlockSpans(content);
      }),
      measure("parseBlocks", () => {
        parseBlocks(content, { messageId: "perf" });
      }),
      measure("blockHash（全部 span）", () => {
        for (const span of scanBlockSpans(content)) blockHash(span.raw);
      }),
      measure("buildOutline", () => {
        buildOutline(content);
      }),
    ];

    for (const line of lines) {
      console.log(
        `  ${line.label.padEnd(28)} avg ${format(line.avg)}  (min ${format(line.min)} / max ${format(line.max)})`,
      );
    }

    await measureBlockNote(content);
    console.log("");
  }

  console.log("提示：D6 的输入路径优化（useDeferredValue）在 DocEditor 里；");
  console.log("      本脚本只负责让 O(全文) 派生链路的退化可见。");
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
