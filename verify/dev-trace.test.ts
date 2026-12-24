/**
 * 开发期 trace 的契约（批 6）：环形上限、新的在前、生产默认关闭。
 */
import { afterEach, describe, expect, it } from "vitest";

import { readTrace, recordTrace, resetTrace, traceEnabled } from "../src/lib/dev/trace";

afterEach(() => resetTrace());

describe("dev trace", () => {
  it("生产环境默认不记录（LOOM_TRACE=1 才开），开发环境默认开", () => {
    expect(traceEnabled({ NODE_ENV: "production" })).toBe(false);
    expect(traceEnabled({ NODE_ENV: "production", LOOM_TRACE: "1" })).toBe(true);
    expect(traceEnabled({ NODE_ENV: "development" })).toBe(true);
  });

  it("记录后可读，新的在前", () => {
    const previous = process.env.LOOM_TRACE;
    process.env.LOOM_TRACE = "1";
    try {
      recordTrace({
        kind: "retrieval",
        query: "q1",
        mode: "chunk",
        pages: 0,
        rawDocs: 1,
        chars: 100,
        droppedChunks: 0,
        droppedDocs: 0,
        docIds: ["d1"],
      });
      recordTrace({ kind: "compile", tag: "t", reason: "signal", docs: 2, outcome: "dispatched" });
      const entries = readTrace(10);
      expect(entries).toHaveLength(2);
      expect(entries[0].kind).toBe("compile");
      expect(entries[1].kind).toBe("retrieval");
    } finally {
      if (previous === undefined) delete process.env.LOOM_TRACE;
      else process.env.LOOM_TRACE = previous;
    }
  });

  it("环形上限：最多保留 100 条", () => {
    const previous = process.env.LOOM_TRACE;
    process.env.LOOM_TRACE = "1";
    try {
      for (let index = 0; index < 130; index += 1) {
        recordTrace({
          kind: "compile",
          tag: `t${index}`,
          reason: "signal",
          docs: 1,
          outcome: "skipped",
        });
      }
      const entries = readTrace(200);
      expect(entries).toHaveLength(100);
      expect(entries[0].kind).toBe("compile");
      if (entries[0].kind === "compile") expect(entries[0].tag).toBe("t129");
    } finally {
      if (previous === undefined) delete process.env.LOOM_TRACE;
      else process.env.LOOM_TRACE = previous;
    }
  });
});
