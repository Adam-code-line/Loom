/**
 * A2 重排（rerank）的纯逻辑守卫：提示词形状、编号解析、重排落位、开关语义。
 *
 * 不连库、不调模型：真实调用由 `pnpm eval:retrieval -- --rerank` 验证
 * （改检索前后跑，指标见对标文档「实施记录 · 批 2」）。
 * 对应 `docs/00-总览与理念/对标WeKnora与screenpipe的第二大脑补全方向.md` §五 A2。
 */
import { describe, expect, it } from "vitest";

import {
  buildRerankMessages,
  parseRerankOrder,
  reorderCandidates,
  rerankEnabled,
  rerankModelConfigured,
  type RerankCandidate,
} from "../src/lib/retrieval/rerank";
import { RERANK_TOP } from "../src/lib/retrieval/limits";

import { withEnv } from "./_harness";

const candidates: RerankCandidate[] = [
  { id: "a", title: "季度复盘", summary: "三个项目的进展与风险" },
  { id: "b", title: "定价方案", summary: "分层定价的取舍" },
  { id: "c", title: "会议记录", summary: "周三例会纪要" },
];

describe("rerank 开关", () => {
  it("未配置 / 0 / off → 关（默认必须关，行为完全不变）", () => {
    for (const value of [undefined, "", "0", "false", "off", "no"]) {
      const enabled = withEnv({ LOOM_RERANK: value }, () => rerankEnabled());
      expect(enabled, String(value)).toBe(false);
    }
  });

  it("1 / true / on / yes → 开（大小写与空白不敏感）", () => {
    for (const value of ["1", "TRUE", " on ", "Yes"]) {
      const enabled = withEnv({ LOOM_RERANK: value }, () => rerankEnabled());
      expect(enabled, value).toBe(true);
    }
  });

  it("模型必须显式配置（思考型旗舰模型会把请求拖到超时，不能走默认兜底）", () => {
    expect(withEnv({ RETRIEVAL_RERANK_MODEL: undefined }, () => rerankModelConfigured())).toBe(false);
    expect(withEnv({ RETRIEVAL_RERANK_MODEL: "  " }, () => rerankModelConfigured())).toBe(false);
    expect(
      withEnv({ RETRIEVAL_RERANK_MODEL: "deepseek/deepseek-flash" }, () =>
        rerankModelConfigured(),
      ),
    ).toBe(true);
  });
});

describe("重排提示词", () => {
  it("候选按编号列出，含标题与摘要", () => {
    const [system, user] = buildRerankMessages("定价怎么定", candidates);
    expect(system.role).toBe("system");
    expect(user.role).toBe("user");
    expect(user.content).toContain("1. 《季度复盘》");
    expect(user.content).toContain("2. 《定价方案》：分层定价的取舍");
    expect(user.content).toContain("问题：定价怎么定");
  });

  it("要求只输出编号数组，并点名取前 RERANK_TOP 条", () => {
    const [, user] = buildRerankMessages("q", candidates);
    expect(user.content).toContain(`前 ${Math.min(RERANK_TOP, candidates.length)} 个编号`);
    expect(user.content).toContain("[3,1,2]");
  });
});

describe("解析模型输出", () => {
  it("纯数组、代码围栏、带解释文字都能取出数组", () => {
    expect(parseRerankOrder("[2,1]", 3)).toEqual([2, 1]);
    expect(parseRerankOrder("```json\n[3, 1]\n```", 3)).toEqual([3, 1]);
    expect(parseRerankOrder("相关度排序如下：[1,3]，其余不相关。", 3)).toEqual([1, 3]);
  });

  it("坏输出返回 null（调用方回退原序）", () => {
    for (const raw of ["", "没有数组", "[]", "[1,", "[0]", "[4]", "[1.5]", '["1"]']) {
      expect(parseRerankOrder(raw, 3), raw).toBeNull();
    }
  });

  it("重复编号去重且保持先后", () => {
    expect(parseRerankOrder("[2,2,1]", 3)).toEqual([2, 1]);
  });
});

describe("重排落位", () => {
  it("被点名的置顶，其余保持原相对顺序，集合不增不减", () => {
    const result = reorderCandidates(["a", "b", "c", "d"], [3, 1], 5);
    expect(result).toEqual(["c", "a", "b", "d"]);
    expect(result.length).toBe(4);
  });

  it("keep 是硬上限：只取前 keep 条置顶，后面的忽略", () => {
    expect(reorderCandidates(["a", "b", "c"], [3, 2, 1], 1)).toEqual(["c", "a", "b"]);
  });

  it("越界 / 空顺序不炸，原序返回", () => {
    expect(reorderCandidates(["a", "b"], [9], 5)).toEqual(["a", "b"]);
    expect(reorderCandidates(["a", "b"], [], 5)).toEqual(["a", "b"]);
    expect(reorderCandidates([], [], 5)).toEqual([]);
  });
});
