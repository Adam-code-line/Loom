/**
 * 对话检索工具契约（docs/05-对话与Agent/对话检索工具方案.md §4.2/§4.3/§4.4）。
 *
 * 纯逻辑，不连数据库、不调模型：
 *   - 工具确实进 Registry，且参数 schema 直接复用 MCP 定义；
 *   - read_doc 的对话侧默认值是 summary（不是 MCP 的 outline）；
 *   - meta 能正确数出 docs，供 context_found 状态帧与观测使用；
 *   - 单轮预算：同参去重、次数上限、字符上限；
 *   - 缺身份时不执行检索；
 *   - 提示词：有工具时出现检索节，无工具时不出现。
 */
import { describe, expect, it } from "vitest";

import { ensureExtensions } from "../src/lib/extensions/loader";
import { getTool, listTools } from "../src/lib/extensions/registry";
import { zodToJsonSchema } from "../src/lib/schema/zod-json-schema";
import { buildChatSystemPrompt } from "../src/lib/chat/system-prompt";
import {
  buildRetrievalToolSpecs,
  normalizeRetrievalArgs,
  registerRetrievalTools,
  retrievalMeta,
  RetrievalTurnBudget,
  RETRIEVAL_MAX_CALLS,
  RETRIEVAL_TOOL_NAMES,
} from "../src/lib/chat/retrieval-tools";
import { MCP_TOOLS, type McpToolOutput } from "../src/lib/mcp/tools";

ensureExtensions();
registerRetrievalTools();

describe("对话检索工具注册", () => {
  it("三件只读工具都已注册，且都来自 MCP 清单", () => {
    const names = listTools().map((t) => t.name);
    const mcpNames = MCP_TOOLS.map((t) => t.name);
    for (const name of RETRIEVAL_TOOL_NAMES) {
      expect(names).toContain(name);
      expect(mcpNames).toContain(name);
    }
  });

  it("参数 schema 直接复用 MCP：search_docs 有 query / folderId / offset", () => {
    const schema = zodToJsonSchema(getTool("search_docs")!.parameters) as {
      type: string;
      properties: Record<string, unknown>;
    };
    expect(schema.type).toBe("object");
    expect(schema.properties).toHaveProperty("query");
    expect(schema.properties).toHaveProperty("folderId");
    expect(schema.properties).toHaveProperty("offset");
    expect(schema.properties).toHaveProperty("scope");
  });

  it("read_doc schema 的 mode 枚举仍是 outline/summary/full", () => {
    const schema = zodToJsonSchema(getTool("read_doc")!.parameters) as {
      properties: Record<string, { enum?: string[] }>;
    };
    expect(schema.properties.mode?.enum).toEqual(["outline", "summary", "full"]);
  });

  it("描述是对话口径且足够短（工具清单每轮全量注入）", () => {
    for (const spec of buildRetrievalToolSpecs()) {
      expect(spec.description.length).toBeLessThan(200);
      expect(spec.description).not.toContain("LOOM_MCP_USER");
    }
  });
});

describe("参数归一与结果 meta", () => {
  it("read_doc 未传 mode → summary；显式 full 保持不变", () => {
    expect(normalizeRetrievalArgs("read_doc", { docId: "d1" })).toMatchObject({
      docId: "d1",
      mode: "summary",
    });
    expect(normalizeRetrievalArgs("read_doc", { docId: "d1", mode: "full" }).mode).toBe("full");
  });

  it("非 read_doc 工具原样透传，且空参数不炸", () => {
    expect(normalizeRetrievalArgs("search_docs", { query: "x" })).toEqual({ query: "x" });
    expect(normalizeRetrievalArgs("search_docs", null)).toEqual({});
  });

  it("search_docs：docs 取 results 条数，空结果标 empty", () => {
    const output: McpToolOutput = {
      outcome: "ok",
      text: "{}",
      data: {
        results: [
          { docId: "a", title: "A" },
          { docId: "b", title: "B" },
        ],
      },
    };
    expect(retrievalMeta("search_docs", output)).toMatchObject({
      docs: 2,
      empty: false,
      docIds: ["a", "b"],
    });
    expect(
      retrievalMeta("search_docs", { outcome: "ok", text: "{}", data: { results: [] } }),
    ).toMatchObject({ docs: 0, empty: true, docIds: [] });
  });

  it("list_topics：docs 取 topics 条数", () => {
    expect(
      retrievalMeta("list_topics", {
        outcome: "ok",
        text: "{}",
        data: { topics: [{ docId: "t1", title: "T" }] },
      }),
    ).toMatchObject({ docs: 1, empty: false, docIds: ["t1"] });
  });

  it("read_doc：成功记 1 篇；not_found 记 0 且 empty", () => {
    expect(
      retrievalMeta("read_doc", {
        outcome: "ok",
        text: "{}",
        data: { docId: "d1" },
      }),
    ).toMatchObject({ docs: 1, empty: false, docIds: ["d1"] });
    expect(
      retrievalMeta("read_doc", {
        outcome: "not_found",
        text: "文档不存在或不可见",
      }),
    ).toMatchObject({ docs: 0, empty: true, docIds: [] });
  });
});

describe("单轮检索预算", () => {
  const okResult = (text: string) => ({ text });

  it("同参（含键顺序不同）命中缓存，不重复计数", () => {
    const budget = new RetrievalTurnBudget(3, 1000);
    expect(budget.gate("search_docs", { query: "定价", limit: 5 }).kind).toBe("ok");
    budget.record("search_docs", { query: "定价", limit: 5 }, okResult("hit"));

    const again = budget.gate("search_docs", { limit: 5, query: "定价" });
    expect(again.kind).toBe("cached");
    if (again.kind === "cached") expect(again.result).toEqual({ text: "hit" });
  });

  it("次数上限：第 N+1 次被拦，并给出收尾指令", () => {
    const budget = new RetrievalTurnBudget(2, 1000);
    for (let i = 0; i < 2; i += 1) {
      expect(budget.gate("search_docs", { query: `q${i}` }).kind).toBe("ok");
      budget.record("search_docs", { query: `q${i}` }, okResult("x"));
    }
    const blocked = budget.gate("search_docs", { query: "q3" });
    expect(blocked.kind).toBe("over_budget");
    if (blocked.kind === "over_budget") {
      expect(blocked.text).toContain("本轮检索次数已用完");
      expect(blocked.text).toContain("不要再次调用");
    }
  });

  it("字符上限：累计结果超限后拦下", () => {
    const budget = new RetrievalTurnBudget(10, 10);
    budget.record("read_doc", { docId: "d1" }, okResult("0123456789"));
    expect(budget.gate("read_doc", { docId: "d2" }).kind).toBe("over_budget");
  });

  it("默认预算与方案一致", () => {
    expect(RETRIEVAL_MAX_CALLS).toBe(6);
    const budget = new RetrievalTurnBudget();
    for (let i = 0; i < RETRIEVAL_MAX_CALLS; i += 1) {
      expect(budget.gate("search_docs", { query: `q${i}` }).kind).toBe("ok");
      budget.record("search_docs", { query: `q${i}` }, okResult("x"));
    }
    expect(budget.gate("search_docs", { query: "last" }).kind).toBe("over_budget");
  });
});

describe("身份与工具执行边界", () => {
  it("缺 ownerId 时不执行检索，返回可读提示", async () => {
    const spec = buildRetrievalToolSpecs().find((s) => s.name === "search_docs")!;
    const result = await spec.execute({ query: "定价" });
    expect("text" in result && result.text).toContain("缺少用户身份");
    expect("text" in result && result.meta).toMatchObject({ docs: 0, empty: true });
  });
});

describe("提示词", () => {
  const withTools = buildChatSystemPrompt("我库里有关于定价的文档吗", true);
  const withoutTools = buildChatSystemPrompt("我库里有关于定价的文档吗", false);

  it("有工具时出现【检索你的文档库】一节，并点名三件工具", () => {
    expect(withTools).toContain("【检索你的文档库】");
    expect(withTools).toContain("search_docs");
    expect(withTools).toContain("read_doc");
    expect(withTools).toContain("list_topics");
  });

  it("无工具时不提检索节（提了也调不了）", () => {
    expect(withoutTools).not.toContain("【检索你的文档库】");
  });

  it("source 规则同时覆盖【用户上下文】与工具检索结果", () => {
    expect(withTools).toContain("【用户上下文】");
    expect(withTools).toContain("检索工具");
  });
});
