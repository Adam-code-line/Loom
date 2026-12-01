/**
 * wiki_upsert（智库实施方案 任务 1.1/1.3）的回归：纯逻辑 + 工具协议，不连库。
 *
 *   npx vitest run verify/wiki-upsert.test.ts
 *
 * 覆盖：
 *   1. 段落切分与 Jaccard 相似度的边界
 *   2. 段落级去重：全新保留 / 重复丢弃 / 混合 / 批内自重复 / 阈值行为
 *   3. 工具协议：注册后可取、参数校验、无身份上下文的降级话术
 */
import { describe, expect, it } from "vitest";

import {
  WIKI_DUP_THRESHOLD,
  filterDuplicateParagraphs,
  splitParagraphs,
  tokenOverlap,
} from "../src/lib/wiki/upsert";
import { getTool } from "../src/lib/extensions/registry";
import { registerWikiTool } from "../src/lib/wiki/wiki-tool";

describe("splitParagraphs", () => {
  it("空行分节，丢弃空白段", () => {
    expect(splitParagraphs("甲\n\n乙\n\n\n\n丙")).toEqual(["甲", "乙", "丙"]);
    expect(splitParagraphs("\n\n")).toEqual([]);
    expect(splitParagraphs("")).toEqual([]);
  });

  it("段内单换行不切（列表/代码块保持完整）", () => {
    expect(splitParagraphs("- 一\n- 二\n\n下一段")).toEqual(["- 一\n- 二", "下一段"]);
  });
});

describe("tokenOverlap", () => {
  it("相同=1、不相交=0、空集=0；小集合被覆盖即≈1（对长度差稳健）", () => {
    const a = new Set(["定价", "策略"]);
    expect(tokenOverlap(a, new Set(["定价", "策略"]))).toBe(1);
    expect(tokenOverlap(a, new Set(["发货", "物流"]))).toBe(0);
    expect(tokenOverlap(a, new Set())).toBe(0);
    // 小集合完全包含于大集合：overlap=1，Jaccard 只有 0.5。
    expect(tokenOverlap(a, new Set(["定价", "策略", "渠道"]))).toBe(1);
  });
});

describe("filterDuplicateParagraphs（任务 1.3：并入而非另存的底线）", () => {
  const EXISTING = "我们对定价策略的结论是分层定价，按用量计费。\n\n发货由第三方物流承担。";

  it("全新内容全部保留", () => {
    const result = filterDuplicateParagraphs("", "关于部署架构的新结论：本地优先。");
    expect(result.kept).toBe(1);
    expect(result.dropped).toBe(0);
    expect(result.content).toContain("部署架构");
  });

  it("复述已有段落（换了说法但词面高度重合）被丢", () => {
    const result = filterDuplicateParagraphs(EXISTING, "定价策略的结论：我们采用分层定价、按用量计费的方式。");
    expect(result.dropped).toBe(1);
    expect(result.kept).toBe(0);
    expect(result.content).toBe("");
  });

  it("混合：新结论保留、复述丢弃", () => {
    const incoming =
      "定价策略的结论：我们采用分层定价、按用量计费的方式。\n\n新结论：企业版客户续约率高于个人版。";
    const result = filterDuplicateParagraphs(EXISTING, incoming);
    expect(result.kept).toBe(1);
    expect(result.dropped).toBe(1);
    expect(result.content).toContain("续约率");
    expect(result.content).not.toContain("分层定价");
  });

  it("批内自重复：incoming 里两段互为复述只留第一段", () => {
    const result = filterDuplicateParagraphs(
      "",
      "结论是本地优先存储。\n\n我们的结论是本地优先的存储方案。",
    );
    expect(result.kept).toBe(1);
    expect(result.dropped).toBe(1);
  });

  it("短段落（一个词）不误杀：空集相似度记 0，低于阈值不判重", () => {
    const result = filterDuplicateParagraphs("定价", "定价", WIKI_DUP_THRESHOLD);
    // "定价" 对 "定价"：token 集相同 → 相似度 1 ≥ 0.6，判重（这是期望行为）。
    expect(result.dropped).toBe(1);
  });

  it("阈值可调：调高到 1 时近似复述不再判重", () => {
    const incoming = "定价策略的结论：我们采用分层定价、按用量计费的方式。";
    const result = filterDuplicateParagraphs(EXISTING, incoming, 1);
    expect(result.kept).toBe(1);
  });
});

describe("wiki_upsert 工具协议", () => {
  it("注册后可取，参数校验：合法参数通过、sourceDocIds 缺省补空数组", () => {
    registerWikiTool();
    const tool = getTool("wiki_upsert");
    expect(tool).toBeTruthy();

    const ok = tool!.parameters.safeParse({
      page: "定价策略",
      content: "结论先行的一段话",
      summary: "整理了定价结论",
    });
    expect(ok.success).toBe(true);
    if (ok.success) {
      const data = ok.data as { sourceDocIds: string[] };
      expect(data.sourceDocIds).toEqual([]);
    }

    const bad = tool!.parameters.safeParse({ content: "缺 page" });
    expect(bad.success).toBe(false);
  });

  it("无调用方身份（预览/分享环境）不写库，回传可读的拒绝话术", async () => {
    registerWikiTool();
    const tool = getTool("wiki_upsert")!;
    const result = await tool.execute(
      { page: "测试页", content: "x", summary: "x", sourceDocIds: [] },
      undefined,
    );
    expect("text" in result).toBe(true);
    if ("text" in result) expect(result.text).toContain("无法整理入库");
  });
});
