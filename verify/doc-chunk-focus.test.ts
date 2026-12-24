/**
 * 文档页 `?chunk=<seq>` 定位守卫（A3 引用到片段）。
 *
 * 只锁纯函数口径：同一份正文里 seq 稳定可回查、摘录折叠空白、
 * 文档改过（seq 不存在）时返回 null 而不是乱指一段。
 * 高亮落点在浏览器里（`ChunkFocus`），由 UI 自测覆盖。
 */
import { describe, expect, it } from "vitest";

import { locateDocChunk } from "../src/lib/documents/chunk-locate";
import { chunkDocument } from "../src/lib/context/chunker";

const CONTENT = ["# 定价复盘", "", "第一段：分层定价的取舍。", "", "第二段：成本结构说明。", "", "## 结论", "", "先做分层版。"].join(
  "\n",
);

describe("locateDocChunk", () => {
  it("按 seq 回查切分器产出的同一个片段（切分确定性）", () => {
    const chunks = chunkDocument(CONTENT);
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      const located = locateDocChunk(CONTENT, chunk.seq);
      expect(located?.seq, String(chunk.seq)).toBe(chunk.seq);
      expect(located?.text).toBe(chunk.text);
    }
  });

  it("摘录折叠空白，长片段带截断标记", () => {
    const located = locateDocChunk(CONTENT, 0)!;
    expect(located.quote).not.toContain("\n");
    const long = locateDocChunk(`正文 ${"内容".repeat(200)}`, 0)!;
    expect(long.quote.endsWith("…")).toBe(true);
  });

  it("seq 越界 / 非法 / 正文已改：返回 null（不硬猜位置）", () => {
    expect(locateDocChunk(CONTENT, 99)).toBeNull();
    expect(locateDocChunk(CONTENT, -1)).toBeNull();
    expect(locateDocChunk(CONTENT, Number.NaN)).toBeNull();
    expect(locateDocChunk("", 0)).toBeNull();
  });
});
