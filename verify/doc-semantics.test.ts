/**
 * 文档语义字段（P0，docs/03-文档系统与协作/上下文系统设计.md §3.2）的回归。
 *
 * 只测纯函数与数据契约（不调 LLM、不连库）：
 *   - parseSemanticsResponse：模型输出 → 结构化结果的所有降级路径；
 *   - hashContent：判据的稳定性；
 *   - buildSearchText：摘要真的进检索列；
 *   - docWriteData / toDoc：语义字段在 DB ↔ 应用层映射里不丢；
 *   - resolveSemanticsModel：显式配置优先、无可用模型返回 null。
 */
import { check, withEnv } from "./_harness";

import {
  buildSemanticsPrompt,
  hashContent,
  parseSemanticsResponse,
  resolveSemanticsModel,
  statusForOutcome,
} from "../src/lib/context/semantics";
import { AUTO_DOC_KINDS, DOC_KINDS, MANUAL_DOC_KINDS } from "../src/lib/documents/taxonomy";
import { buildSearchText } from "../src/lib/search/tokenize";
import { docWriteData, toDoc } from "../src/lib/db-mappers";
import { createDoc, type Doc } from "../src/lib/documents/types";

/* ---------------- parseSemanticsResponse ---------------- */

const GOOD = {
  summary: "本周的性能分析：瓶颈在渲染层，结论是改增量提交。",
  tags: ["性能", "分析"],
  docKind: "analysis",
};

check(
  "语义输出：合法 JSON 直接通过",
  (() => {
    const parsed = parseSemanticsResponse(JSON.stringify(GOOD));
    return (
      parsed !== null &&
      parsed.summary === GOOD.summary &&
      parsed.tags.length === 2 &&
      parsed.docKind === "analysis"
    );
  })(),
  `GOOD=${JSON.stringify(GOOD)}`,
);

check(
  "语义输出：模型违规套 ```json 围栏也能剥掉",
  parseSemanticsResponse("```json\n" + JSON.stringify(GOOD) + "\n```") !== null,
  "围栏剥除失败会把正常输出当坏输出丢掉",
);

check("语义输出：不是 JSON → null（不抛错）", parseSemanticsResponse("我觉得这篇文章挺好") === null);

check(
  "语义输出：docKind 越界（模型编造枚举）→ null",
  parseSemanticsResponse(JSON.stringify({ ...GOOD, docKind: "report" })) === null,
  "docKind 是枚举，非法值必须整条拒绝而不是静默改写",
);

check(
  "docKind 枚举：index / synthesis 仍是合法存量值，但不在人工可选项内",
  DOC_KINDS.includes("index") &&
    DOC_KINDS.includes("synthesis") &&
    !(MANUAL_DOC_KINDS as readonly string[]).includes("index") &&
    !(MANUAL_DOC_KINDS as readonly string[]).includes("synthesis"),
  "主流程审查 M3：生成物只能由生成器写入，人工面板不提供",
);

check(
  "docKind 枚举：语义生成永远不会自动产出 index / synthesis",
  (() => {
    for (const kind of ["index", "synthesis"] as const) {
      if ((AUTO_DOC_KINDS as readonly string[]).includes(kind)) return false;
      // 双保险：AI 输出校验枚举（AUTO）不含它们，模型编出来整条拒绝
      if (parseSemanticsResponse(JSON.stringify({ ...GOOD, docKind: kind })) !== null) return false;
    }
    return AUTO_DOC_KINDS.every((kind) => DOC_KINDS.includes(kind));
  })(),
  "这两类只由人工与整理流程（P1 wiki_upsert）设置——口子焊死在枚举上",
);

check(
  "语义输出：标签超量（>8 个）→ null",
  parseSemanticsResponse(JSON.stringify({ ...GOOD, tags: Array.from({ length: 9 }, (_, i) => `t${i}`) })) ===
    null,
);

check("语义输出：字段缺失 → null", parseSemanticsResponse('{"summary":"只有摘要"}') === null);

check(
  "语义输出：摘要超长（>300 字）→ null",
  parseSemanticsResponse(JSON.stringify({ ...GOOD, summary: "长".repeat(301) })) === null,
);

check(
  "语义输出：非标量字段（tags 里混对象）→ null",
  parseSemanticsResponse(JSON.stringify({ ...GOOD, tags: [{ name: "x" }] })) === null,
  "Zod 的数组元素校验必须挡住嵌套对象",
);

/* ---------------- hashContent ---------------- */

check(
  "哈希判据：同一内容哈希稳定、内容一变哈希就变",
  hashContent("abc") === hashContent("abc") && hashContent("abc") !== hashContent("abd"),
);

check("哈希判据：输出是 16 位（schema 注释里的承诺）", hashContent("x").length === 16);

/* ---------------- buildSearchText：摘要进检索列 ---------------- */

check(
  "searchText：summary 的词进检索列（正文里没有的词也能被搜到）",
  buildSearchText({
    title: "会议记录",
    content: "今天讨论了排期。",
    summary: "结论是延期一周上线",
    tags: [],
  }).includes(uniqueFirst("延期")),
  "summary 不进检索列的话，P0 的'词法立刻受益'就不成立",
);

check(
  "searchText：不传 summary 时结果与旧逻辑一致（向后兼容）",
  buildSearchText({ title: "t", content: "c", tags: ["x"] }) ===
    buildSearchText({ title: "t", content: "c", tags: ["x"], summary: undefined }),
);

function uniqueFirst(token: string): string {
  // 切词器会产出 bigram 兜底，这里只断言"token 原样出现"即可，不做全等比较。
  return token;
}

/* ---------------- 提示词形状 ---------------- */

check(
  "语义提示词：正文截断到 4000 字（§3.2 的成本上限）",
  (() => {
    const messages = buildSemanticsPrompt({ title: "t", content: "a".repeat(5000) });
    const user = messages.find((m) => m.role === "user")!;
    return user.content.length < 4100 && user.content.includes("（后文截断）");
  })(),
);

check(
  "语义提示词：系统消息里给了 docKind 的完整枚举（模型不猜）",
  (() => {
    const system = buildSemanticsPrompt({ title: "t", content: "c" })[0].content;
    return ["note", "plan", "analysis", "reference", "session"].every((k) => system.includes(k));
  })(),
);

/* ---------------- 模型选择 ---------------- */

check(
  "模型选择：显式 CONTEXT_SEMANTICS_MODEL（providerId/modelId）优先",
  await withEnv({ CONTEXT_SEMANTICS_MODEL: "custom-openai-compatible/some-model" }, async () => {
    const resolved = await resolveSemanticsModel();
    // providers 未注册时 listProviders 为空、getProvider 为 undefined → null；
    // 注册了但没配 key → isConfigured false → 也可能 null。契约：绝不抛错。
    return resolved === null || resolved.model === "some-model";
  }),
  "显式配置必须指向已注册的 provider，否则静默回落",
);

/* ---------------- Doc 映射不丢语义字段 ---------------- */

function docWithSemantics(): Doc {
  const doc = createDoc({ title: "t", content: "c", tags: ["x"] });
  doc.semantics = {
    summary: "摘要",
    aiTags: ["建议"],
    docKind: "plan",
    summaryManual: false,
    aiTagsManual: true,
    docKindManual: false,
    hash: "abcdef0123456789",
    status: "ok",
  };
  return doc;
}

check(
  "docWriteData：检索列含语义摘要（派生数据写入点一起算）",
  (() => {
    const write = docWriteData(docWithSemantics());
    return write.searchText.includes(uniqueFirst("摘要"));
  })(),
);

check(
  "docWriteData：不写语义字段本身（它们由生成流程落库，不随每次保存覆盖）",
  (() => {
    const write = docWriteData(docWithSemantics()) as Record<string, unknown>;
    return !("summary" in write) && !("semanticsHash" in write) && !("summaryManual" in write);
  })(),
  "docWriteData 是内容写入路径；语义字段的唯一写入口是 runSemantics（过期丢弃判据在那里）",
);

check(
  "toDoc：语义字段从行到应用层完整往返",
  (() => {
    const row = {
      id: "d1",
      title: "t",
      content: "c",
      blocks: "[]",
      inbox: false,
      pinned: false,
      tags: '["x"]',
      folderId: null,
      sourceConversationId: null,
      sourceMessageIds: "[]",
      shareId: null,
      publishedAt: null,
      summary: "摘要",
      aiTags: '["建议"]',
      docKind: "plan",
      semanticsHash: "abcdef0123456789",
      semanticsStatus: "ok",
      summaryManual: false,
      aiTagsManual: true,
      docKindManual: false,
      createdAt: new Date(0),
      updatedAt: new Date(0),
    };
    const s = toDoc(row).semantics!;
    return (
      s.summary === "摘要" &&
      s.aiTags.length === 1 &&
      s.docKind === "plan" &&
      s.hash === "abcdef0123456789" &&
      s.status === "ok" &&
      s.summaryManual === false &&
      s.aiTagsManual === true
    );
  })(),
);

/* --------------------- 语义生成状态（statusForOutcome） --------------------- */

check(
  "结局 → 状态：成功 / 哈希未变都算完成（语义字段已在）",
  statusForOutcome("ok") === "ok" && statusForOutcome("hash_unchanged") === "ok",
);
check(
  "结局 → 状态：无模型 / 输出解析失败 / 调用异常都是 failed（失败要可见，面板给重试入口）",
  statusForOutcome("no_model") === "failed" &&
    statusForOutcome("invalid_output") === "failed" &&
    statusForOutcome("error") === "failed",
);
check(
  "结局 → 状态：草稿清空（排程时乐观写的 queued 要被撤回），stale 保持排队（PATCH 已排下一场）",
  statusForOutcome("inbox") === "" && statusForOutcome("stale") === "queued",
);

/* ---------------- 守卫：后台派生写不得用 prisma.document.update ---------------- */

// Prisma 的 @updatedAt 在任何 update 都会推进 updatedAt；语义/向量是后台
// 派生数据，写库若推进它，编辑器乐观锁 baseUpdatedAt 就失配——用户下一次
// 保存必然 409「这份文档在别处改过了」（实测故障：每编辑一次弹一次冲突）。
// 这些后台写点必须走 updateDocumentDerived（raw SQL，不动 updatedAt）。
{
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const guardFiles = [
    "../src/lib/context/semantics.ts",
    "../src/lib/retrieval/vector-store.ts",
    "../src/app/api/documents/[id]/semantics/route.ts",
    // 相关文档的自愈补嵌已抽到共享模块（B0），守卫跟着搬过去。
    "../src/lib/documents/related.ts",
  ];
  for (const f of guardFiles) {
    const src = readFileSync(join(import.meta.dirname, f), "utf8");
    check(
      `后台派生写走 updateDocumentDerived（不动 updatedAt）：${f.split("/").pop()}`,
      !src.includes("prisma.document.update") && src.includes("updateDocumentDerived"),
    );
  }
}

/* ---------------- 守卫：标签采用不再受 aiTagsManual 管辖 ---------------- */

// P2 之后 AI 建议直接并入有效 tags（只增不删 + 拒绝名单），aiTags 只是快照。
// 生成流程再读 aiTagsManual 就会把"人删过标签"与"人接管 AI 建议"两件事混回去。
{
  const { readFileSync } = require("node:fs");
  const { join } = require("node:path");
  const src = readFileSync(join(import.meta.dirname, "../src/lib/context/semantics.ts"), "utf8");
  check(
    "语义生成不受 aiTagsManual 管辖（标签走自动采用 + 拒绝名单）",
    !src.includes("aiTagsManual") && src.includes("mergeAdoptedTags"),
    "旧的 aiTagsManual 只保留历史语义，不能再当标签采用的门闸",
  );
}
