/**
 * 工件线退役的守门测试（docs/06-工程与基础设施/UI优化与旧功能淘汰方案.md §2）。
 *
 *   npx vitest run verify/retire-artifacts.test.ts
 *
 * 覆盖四件事：
 *   1. 迁移桥 `serializeArtifactToMarkdown` 的还原质量——旧 `Artifact.blocks`
 *      的节点序列化成 markdown 后，解析器读到的块与旧工作台渲染的是同一份协议
 *      （markdown 回原文、其余块回围栏、未知 kind 原样保留不吞内容）；
 *   2. 协议层不再认 artifact：围栏解析不产 artifact 块、目录 / 注册表均无它；
 *   3. 迁移脚本 `scripts/retire-artifacts.ts` 的关键安全行为还在
 *      （--dry-run / 备份 / 事务内建稿删件 / 版本快照 + 语义调度）；
 *   4. `src/lib/artifacts` 只剩迁移桥一个文件（其余模块删了就别长回来）。
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { serializeArtifactToMarkdown } from "../src/lib/artifacts/serialize";
import { getBlock, listBlocks } from "../src/lib/extensions/registry";
import { listComponentBlockEntries, listLayoutBlockEntries } from "../src/lib/chat/block-catalog";
import { ensureExtensions } from "../src/lib/extensions/loader";

import { check } from "./_harness";

ensureExtensions();

const chartProps = {
  chartType: "bar",
  title: "访问量",
  data: [
    { 月份: "1 月", 次数: 12 },
    { 月份: "2 月", 次数: 30 },
  ],
  xKey: "月份",
  yKeys: ["次数"],
};

// ── 1. 迁移桥的还原质量 ─────────────────────────────────────────────

const md = serializeArtifactToMarkdown([
  { id: "n1", kind: "markdown", props: { source: "# 标题\n\n正文段落" } },
  { id: "n2", kind: "chart", props: chartProps },
]);

check(
  "markdown 节点回原文（不裹围栏）",
  md.startsWith("# 标题") && !md.includes("```markdown"),
  `实际开头：${JSON.stringify(md.slice(0, 40))}`,
);

{
  const blocks = parseBlocks(md);
  const kinds = blocks.map((b) => b.kind);
  check(
    "序列化后可重新解析出同样的块序列",
    kinds.length === 2 && kinds[0] === "markdown" && kinds[1] === "chart",
    `实际 kinds：${JSON.stringify(kinds)}`,
  );
  const chart = blocks.find((b) => b.kind === "chart") as
    | { chartType?: string; data?: unknown[] }
    | undefined;
  check(
    "chart 块属性保真（类型与数据行数不变）",
    chart?.chartType === "bar" && chart?.data?.length === 2,
    `实际：${JSON.stringify(chart)}`,
  );
}

{
  // 空 source 的 markdown 节点不能人间蒸发：落成围栏走降级，内容仍可见。
  const out = serializeArtifactToMarkdown([
    { id: "n3", kind: "markdown", props: { source: "   " } },
  ]);
  check(
    "markdown 节点无正文时退化为围栏（不静默吞掉节点）",
    out.includes("```markdown"),
    `实际：${JSON.stringify(out)}`,
  );
}

{
  // 未注册 kind：原样序列化，解析侧退化为 markdown 源文本——与 blocks-parser
  // 的降级策略一致（诚实展示，不悄悄丢内容）。
  const out = serializeArtifactToMarkdown([
    { id: "n4", kind: "retired-widget", props: { note: "旧扩展块的残留" } },
  ]);
  const blocks = parseBlocks(out);
  check(
    "未知 kind 原样保留为围栏文本（解析器不认，也不丢）",
    out.includes("```retired-widget") && blocks.every((b) => b.kind === "markdown"),
    `实际 blocks：${JSON.stringify(blocks.map((b) => b.kind))}`,
  );
}

// ── 2. 协议层不再认 artifact ────────────────────────────────────────

{
  const blocks = parseBlocks('```artifact\n{"kind":"artifact","id":"a1"}\n```');
  check(
    "artifact 围栏不再解析成 artifact 块",
    blocks.every((b) => (b.kind as string) !== "artifact"),
    `实际 kinds：${JSON.stringify(blocks.map((b) => b.kind))}`,
  );
}

check(
  "注册表里没有 artifact 块",
  getBlock("artifact") === undefined,
  `实际：${JSON.stringify(getBlock("artifact")?.kind)}`,
);

check(
  "目录（页面积木 / 组件清单）里都没有 artifact",
  !listLayoutBlockEntries().some((e) => e.kind === "artifact") &&
    !listComponentBlockEntries().some((e) => e.kind === "artifact") &&
    !listBlocks().some((b) => b.kind === "artifact"),
  `实际 blocks：${JSON.stringify(listBlocks().map((b) => b.kind))}`,
);

// ── 3. 迁移脚本的安全行为 ───────────────────────────────────────────

const scriptSrc = readFileSync(
  path.join(process.cwd(), "scripts/retire-artifacts.ts"),
  "utf8",
);

check(
  "迁移脚本支持 --dry-run 且默认先备份到 data/artifacts-backup-*.json",
  scriptSrc.includes("--dry-run") && scriptSrc.includes("artifacts-backup-"),
);

check(
  "迁移是同事务「建文档 + 删工件」（$transaction 内 artifact.delete）",
  scriptSrc.includes("$transaction") && scriptSrc.includes("artifact.delete"),
);

check(
  "迁移后补版本快照与语义调度（与定稿同款收尾）",
  scriptSrc.includes("snapshotDocument") && scriptSrc.includes("scheduleSemantics"),
);

// ── 4. 目录守卫：lib/artifacts 只剩迁移桥 ───────────────────────────

{
  const files = readdirSync(path.join(process.cwd(), "src/lib/artifacts")).sort();
  check(
    "src/lib/artifacts 只剩 serialize.ts",
    files.length === 1 && files[0] === "serialize.ts",
    `实际：${JSON.stringify(files)}`,
  );
}
