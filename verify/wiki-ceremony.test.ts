/**
 * 整理仪式感（智库可感知方案 阶段三 E/F）的回归：
 *
 *   npx vitest run verify/wiki-ceremony.test.ts
 *
 * 覆盖：
 *   1. 鲁姆状态机的整理事件转移——执行期进"编织"（劳动）、完成进"庆祝"，
 *      睡着也能被叫起来干活；error 演出不被打断（演满 SETTLE）。
 *   2. 注入横幅的 source 块提取——混合块只挑 source、顺序保持、空列表。
 *   3. 状态帧协议：wiki_upsert 帧的字段形状（协议契约锁形状，防字段名漂移）。
 */
import { describe, expect, it } from "vitest";

import { transition } from "../src/lib/mascot/machine";
import type { MascotState } from "../src/lib/mascot/sprite";
import { collectSourceBlocks } from "../src/components/chat/WikiInjectBanner";
import type { ChatStreamStatus } from "../src/lib/chat/types";

describe("鲁姆 × 整理仪式感（阶段三 E）", () => {
  const STATES: MascotState[] = [
    "idle",
    "thinking",
    "weaving",
    "celebrating",
    "error",
    "sleeping",
    "listening",
  ];

  it("WIKI_INGEST_START → weaving（参与劳动）：idle/thinking/sleeping/listening 都能进", () => {
    for (const state of ["idle", "thinking", "sleeping", "listening"] as MascotState[]) {
      expect(transition(state, "WIKI_INGEST_START")).toBe("weaving");
    }
  });

  it("celebrating 中新工作开始会打断庆祝（劳动优先）；weaving 不自我抖动", () => {
    expect(transition("celebrating", "WIKI_INGEST_START")).toBe("weaving");
    expect(transition("weaving", "WIKI_INGEST_START")).toBe("weaving");
  });

  it("WIKI_INGEST_DONE → celebrating（落库成功值得庆祝），从任何劳动态可达", () => {
    for (const state of STATES.filter((s) => s !== "error")) {
      expect(transition(state, "WIKI_INGEST_DONE")).toBe("celebrating");
    }
  });

  it("error 演出不接受整理事件（演满 5s SETTLE 再说）", () => {
    expect(transition("error", "WIKI_INGEST_START")).toBe("error");
    expect(transition("error", "WIKI_INGEST_DONE")).toBe("error");
  });
});

describe("注入横幅的 source 块提取（阶段三 F）", () => {
  it("混合块只挑 source，顺序保持", () => {
    const blocks = [
      { kind: "markdown" },
      { kind: "source", title: "定价策略", docId: "d1", level: "wiki" },
      { kind: "table" },
      { kind: "source", title: "Q3 复盘", docId: "d2" },
    ];
    const picked = collectSourceBlocks(blocks);
    expect(picked).toHaveLength(2);
    expect(picked[0].title).toBe("定价策略");
    expect(picked[1].docId).toBe("d2");
  });

  it("没有 source 块 → 空列表（横幅不渲染，红线：不造假）", () => {
    expect(collectSourceBlocks([{ kind: "markdown" }, { kind: "chart" }])).toEqual([]);
    expect(collectSourceBlocks([])).toEqual([]);
  });
});

describe("整理状态帧协议契约（阶段三 E）", () => {
  it("执行帧带 stage/title/sources；完成帧带 outcome/docId/kept/dropped", () => {
    const running: ChatStreamStatus = {
      stage: "wiki_upsert",
      title: "定价策略",
      sources: 3,
    };
    const done: ChatStreamStatus = {
      stage: "wiki_upsert_done",
      outcome: "created",
      title: "定价策略",
      docId: "doc_abc123",
      kept: 4,
      dropped: 2,
    };
    expect(running.stage).toBe("wiki_upsert");
    expect(done.stage).toBe("wiki_upsert_done");
    // outcome 枚举锁死：前端完成卡的文案分支依赖它。
    expect(["created", "merged", "noop"]).toContain(done.outcome);
  });
});
