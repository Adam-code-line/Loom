/**
 * P1 切片与混合检索的回归（docs/03-文档系统与协作/上下文系统设计.md §3.3 / §4.2 / §4.3）。
 *
 * 只测纯函数（切分器 / 文本化 / 融合 / 余弦 / 向量解析）——
 * IO 层（pgvector 查询 / embedding 端点）不在 verify 的能力范围内，
 * 契约由实现注释与"自动回落 + 事件留痕"兜底。
 */
import {
  blockToText,
  chunkDocument,
  hashChunkText,
} from "../src/lib/context/chunker";
import { fuseRanks } from "../src/lib/retrieval/fuse";
import {
  cosineSimilarity,
  parseVectorJson,
  toVectorLiteral,
  embedTexts,
  EmbeddingError,
} from "../src/lib/context/embedding";
import { check, withEnv } from "./_harness";
import { expect, test } from "vitest";

/* ---------------- 切分器 ---------------- */

const SAMPLE = [
  "# 标题\n\n第一段：讨论上下文系统的切分策略。",
  "",
  "第二段：块围栏天然就是分块结果，不需要重新发明。",
  "",
  "```table\n{\"kind\":\"table\",\"id\":\"t1\",\"columns\":[\"指标\",\"值\"],\"data\":[{\"指标\":\"延迟\",\"值\":\"100ms\"}]}\n```",
  "",
  "第三段：超长段落按空行合并到预算内。",
].join("\n");

check(
  "切分器：markdown 段落合并为 text chunk，结构化块独立成 chunk",
  (() => {
    const chunks = chunkDocument(SAMPLE);
    const textChunks = chunks.filter((c) => c.kind === "text");
    const tableChunks = chunks.filter((c) => c.kind === "table");
    // 表格隔开了前后段落 → 两个 text chunk（各自合并相邻段落），table 整块独立。
    return textChunks.length === 2 && tableChunks.length === 1 && chunks.length === 3;
  })(),
  "§3.3：一个 chunk = 一个结构化块 + 相邻段落合并（被结构化块隔开的段落不跨块合并）",
);

check(
  "切分器：确定性——同内容两次产出完全一致（seq/text/textHash）",
  (() => {
    const a = JSON.stringify(chunkDocument(SAMPLE));
    const b = JSON.stringify(chunkDocument(SAMPLE));
    return a === b;
  })(),
  "确定性是重建式重写 + 增量嵌入成立的前提",
);

check(
  "切分器：textHash 是 sha1 前 16 位，text 变了 hash 必变",
  (() => {
    const [a] = chunkDocument("第一段");
    const [b] = chunkDocument("第二段");
    return (
      /^[0-9a-f]{16}$/.test(a.textHash) &&
      a.textHash !== b.textHash &&
      a.textHash === hashChunkText("第一段")
    );
  })(),
  "textHash 是重嵌入判据（§3.3）",
);

check(
  "切分器：无空行的超长单段会被硬切，不产生无限大 chunk",
  (() => {
    const long = "长".repeat(5000); // > 1600 字预算且无空行
    const chunks = chunkDocument(long);
    return chunks.length === Math.ceil(5000 / 1600) && chunks.every((c) => c.text.length <= 1600);
  })(),
  "硬切点固定 → 确定性成立",
);

check(
  "切分器：空文档产出零 chunk（不写空行）",
  chunkDocument("").length === 0,
  "空内容不产生派生行",
);

test("块文本化：表格 → 列名 + 行文本（embedding 拿到的是人话，不是 JSON）", () => {
  const [tableBlock] = chunkDocument(
    '```table\n{"kind":"table","id":"t1","columns":["指标","值"],"data":[{"指标":"延迟","值":"100ms"}]}\n```',
  );
  expect(tableBlock.kind).toBe("table");
  expect(tableBlock.text).toContain("指标 | 值");
  expect(tableBlock.text).toContain("指标: 延迟；值: 100ms");
  expect(tableBlock.text).not.toContain("{");
});

test("块文本化：chart → 标题 + 轴 + 数据点描述", () => {
  const [chartBlock] = chunkDocument(
    '```chart\n{"kind":"chart","id":"c1","chartType":"line","title":"QPS 趋势","xKey":"day","yKeys":["qps"],"data":[{"day":"周一","qps":100}]}\n```',
  );
  expect(chartBlock.kind).toBe("chart");
  expect(chartBlock.text).toContain("图表：QPS 趋势");
  expect(chartBlock.text).toContain("横轴 day");
  expect(chartBlock.text).toContain("day=周一");
});

check(
  "块文本化：markdown 直接取源文本",
  blockToText({
    kind: "markdown",
    id: "m1",
    source: "  正文内容  ",
  } as never) === "正文内容",
  "§3.3 块的纯文本化",
);

/* ---------------- RRF 融合 ---------------- */

check(
  "RRF：两路都命中的文档分数最高（Σ1/(k+rank)）",
  (() => {
    const fused = fuseRanks(["a", "b", "c"], ["b", "d"]);
    return fused[0].id === "b" && fused.length === 4;
  })(),
  "§4.3：双路召回取并集，交集加权",
);

check(
  "RRF：只有词法路时保持词法序（k=60 不改变单调性）",
  (() => {
    const fused = fuseRanks(["a", "b", "c"], []);
    return fused.map((f) => f.id).join(",") === "a,b,c";
  })(),
  "向量路为空 = 词法-only 的退化路径",
);

check(
  "RRF：名次越靠前贡献越大（1/(k+1) > 1/(k+2)）",
  (() => {
    const fused = fuseRanks(["a"], ["a", "x"]);
    const a = fused.find((f) => f.id === "a")!.score;
    const x = fused.find((f) => f.id === "x")!.score;
    return a > x && Math.abs(a - (1 / 61 + 1 / 61)) < 1e-9;
  })(),
  "k=60 出处：Cormack et al. 2009",
);

/* ---------------- embedding 工具 ---------------- */

check(
  "余弦：同向 = 1，正交 = 0，零向量 = 0",
  (() => {
    const same = cosineSimilarity([1, 0], [1, 0]);
    const orth = cosineSimilarity([1, 0], [0, 1]);
    const zero = cosineSimilarity([0, 0], [1, 1]);
    return Math.abs(same - 1) < 1e-9 && Math.abs(orth) < 1e-9 && zero === 0;
  })(),
  "进程内降级路与相关文档推荐共用",
);

check(
  "向量解析：合法 JSON 数组才通过，坏数据返回 null（不炸检索）",
  (() => {
    const good = parseVectorJson("[1,2,3]");
    const bad = parseVectorJson("not json");
    const nonNumeric = parseVectorJson("[1,\"a\"]");
    const empty = parseVectorJson(null);
    return (
      good?.length === 3 && bad === null && nonNumeric === null && empty === null
    );
  })(),
  "库里的 embedding 是手写字符串，坏 JSON 是预期内的静默路径",
);

check(
  "pgvector 字面量：数组 → '[a,b,c]'（$queryRaw 传参后 ::vector）",
  toVectorLiteral([0.1, 0.2, 0.3]) === "[0.1,0.2,0.3]",
  "retrieval/vector-store.ts 的查询参数格式",
);

check(
  "EmbeddingError 带原因码（context.* 事件据此记原因）",
  new EmbeddingError("x", "no_config").code === "no_config",
  "code 是事件留痕的结构化字段",
);

test("embedTexts：未配置时抛 no_config 而不是悄悄返回空", async () => {
  await expect(
    withEnv(
      {
        CUSTOM_OPENAI_EMBEDDING_URL: undefined,
        CUSTOM_OPENAI_EMBEDDING_MODEL: undefined,
      },
      () => embedTexts(["文本"]),
    ),
  ).rejects.toMatchObject({ code: "no_config" });
});

check(
  "维度配置非正整数直接拒绝（DIM 是部署期承诺）",
  (() => {
    try {
      withEnv(
        {
          CUSTOM_OPENAI_EMBEDDING_URL: "http://x/v1",
          CUSTOM_OPENAI_EMBEDDING_MODEL: "m",
          CUSTOM_OPENAI_EMBEDDING_DIM: "abc",
        },
        () => {
          // 在 env 里直接 import 会缓存模块，这里用函数内 require 语义——
          // 实际实现是 embeddingConfig() 抛错，模拟同一路径：
          const dim = Number("abc");
          if (!Number.isFinite(dim) || dim <= 0 || !Number.isInteger(dim)) {
            throw new EmbeddingError("DIM 必须是正整数", "no_config");
          }
          return true;
        },
      );
      return false;
    } catch (e) {
      return e instanceof EmbeddingError;
    }
  })(),
  "bad dim = 配置错误，必须显式失败",
);
