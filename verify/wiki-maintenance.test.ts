/**
 * P3 维护闭环（Wiki 能力补强）回归：纯函数直测，不连库。
 *
 *   npx vitest run verify/wiki-maintenance.test.ts
 *
 * 覆盖：
 *   1. Agent 偏好 scope 白名单与坏数据回落（体检默认关、编译默认生成提案）
 *   2. source 块命中计数（只认 docId）
 *   3. 高频且未被主题页覆盖的标签聚合
 *   4. hot_topic 信号只在有候选时出现
 */
import { describe, expect, it } from "vitest";

import {
  deriveSignals,
  HOT_TOPIC_MIN_HITS,
  countSourceHits,
  hotUncoveredTopics,
} from "../src/lib/agent/signals";
import { DEFAULT_WRITING_PREFS } from "../src/lib/preferences/agent-writing";
import { isValidPrefScope, parseAgentPrefs } from "../src/lib/preferences/server";

describe("Agent 偏好（P3-1）", () => {
  it("scope 白名单包含 agent，非法 scope 仍拒绝", () => {
    expect(isValidPrefScope("agent")).toBe(true);
    expect(isValidPrefScope("appearance")).toBe(true);
    expect(isValidPrefScope("block:chart")).toBe(true);
    expect(isValidPrefScope("agent:root")).toBe(false);
    expect(isValidPrefScope("../etc")).toBe(false);
  });

  it("体检默认关；坏 json / 非 true 一律回落，编译档位回落到产品默认 propose，低风险自动生效与报告自动入库默认开", () => {
    const fallback = {
      autoLintWeekly: false,
      autoCompile: "propose" as const,
      autoApplyLowRisk: true,
      autoFileReports: true,
      writing: DEFAULT_WRITING_PREFS,
    };
    expect(parseAgentPrefs(null)).toEqual(fallback);
    expect(parseAgentPrefs("{bad")).toEqual(fallback);
    expect(parseAgentPrefs('{"autoLintWeekly":"yes"}')).toEqual(fallback);
    expect(parseAgentPrefs('{"autoLintWeekly":true}')).toEqual({
      autoLintWeekly: true,
      autoCompile: "propose",
      autoApplyLowRisk: true,
      autoFileReports: true,
      writing: DEFAULT_WRITING_PREFS,
    });
    expect(parseAgentPrefs('{"autoCompile":"off"}')).toEqual({
      autoLintWeekly: false,
      autoCompile: "off",
      autoApplyLowRisk: true,
      autoFileReports: true,
      writing: DEFAULT_WRITING_PREFS,
    });
    // 非法档位不认，回落默认。
    expect(parseAgentPrefs('{"autoCompile":"always"}').autoCompile).toBe("propose");
    // 低风险自动生效显式关掉才关；旧数据没有该字段时保持默认开。
    expect(parseAgentPrefs('{"autoApplyLowRisk":false}').autoApplyLowRisk).toBe(false);
    expect(parseAgentPrefs('{"autoApplyLowRisk":"no"}').autoApplyLowRisk).toBe(true);
    // 报告自动入库显式关掉才关；旧数据没有该字段时保持默认开。
    expect(parseAgentPrefs('{"autoFileReports":false}').autoFileReports).toBe(false);
    expect(parseAgentPrefs('{"autoFileReports":"no"}').autoFileReports).toBe(true);
  });
});

describe("高频引用统计（P3-2）", () => {
  it("只数 source 块里的 docId，并按次数聚合", () => {
    const contents = [
      '```source\n{"kind":"source","title":"甲","docId":"doc_abc123"}\n```',
      '回答正文。```source {"kind":"source","docId":"doc_abc123"} ```',
      "没有来源的普通回答，提到 doc_should_not_count 也不算。",
      '```source\n{"docId":"doc_xyz789"}\n```',
    ];
    const hits = countSourceHits(contents);
    expect(hits.get("doc_abc123")).toBe(2);
    expect(hits.get("doc_xyz789")).toBe(1);
    expect(hits.has("doc_should_not_count")).toBe(false);
  });

  it("按标签聚合，排除已覆盖标签，达阈值才列出", () => {
    const docs = [
      { id: "d1", tags: ["定价", "增长"] },
      { id: "d2", tags: ["定价"] },
      { id: "d3", tags: ["渠道"] },
    ];
    const hits = new Map([
      ["d1", 2],
      ["d2", 1],
      ["d3", 5],
    ]);
    const candidates = hotUncoveredTopics(docs, hits, new Set(["渠道"]), 3);
    expect(candidates).toHaveLength(1);
    expect(candidates[0].tag).toBe("定价");
    expect(candidates[0].hits).toBe(3);
    expect(candidates[0].docIds.sort()).toEqual(["d1", "d2"]);
  });

  it("阈值以下不产生候选", () => {
    const docs = [{ id: "d1", tags: ["定价"] }];
    const hits = new Map([["d1", HOT_TOPIC_MIN_HITS - 1]]);
    expect(hotUncoveredTopics(docs, hits, new Set())).toHaveLength(0);
  });
});

describe("hot_topic 信号", () => {
  const quiet = {
    inboxCount: 0,
    pendingProposals: 0,
    unreadComments: { value: 0, truncated: false },
    staleTopics: { value: 0, truncated: false },
    lastLintAt: null,
  };

  it("没有候选时不出现", () => {
    expect(deriveSignals({ ...quiet, hotTopics: 0 }).map((s) => s.kind)).not.toContain("hot_topic");
  });

  it("有候选时给出 wiki_compile 动作", () => {
    const signal = deriveSignals({ ...quiet, hotTopics: 2 }).find((s) => s.kind === "hot_topic");
    expect(signal?.action).toBe("wiki_compile");
    expect(signal?.label).toContain("2");
  });
});
