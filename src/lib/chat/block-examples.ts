import MiniSearch from "minisearch";
import { getBlock, listBlocks } from "@/lib/extensions/registry";
import { LAYOUT_BLOCK_ORDER } from "@/components/blocks";
import { listComponentBlockEntries } from "@/lib/chat/block-catalog";

/**
 * 提示词的"示例"与"区块清单"都从 Registry 生成 —— 任务 5a（成功率工程）的地基。
 *
 * 为什么不再手写示例：
 *   以前每种块的示例 JSON 写死在 system-prompt.ts 里。块 schema 一改（加字段、
 *   改枚举），示例就悄悄过期，而**模型会照着过期的示例写**——它不知道哪个是真的。
 *   示例改从 BlockSpec.example 生成后，"示例"和"校验"出自同一份 schema，
 *   漂移在物理上不可能发生，而且新增块自动获得示例，不需要再来改提示词。
 *
 * 为什么清单要按需注入：
 *   全量注入 12 个区块时，模型容易挑花眼（在 hero 的位置塞 testimonial），
 *   也更容易编造清单里没有的 kind。按需注入把候选压到"这次真用得上的几个"，
 *   挑错与编造的机会同时变小，提示词也更短。
 */

/** 生成一个"能直接抄"的块示例 JSON（紧凑单行，含 kind / id）。 */
export function blockExampleJson(kind: string, id = `${kind}1`): string | null {
  const spec = getBlock(kind);
  if (!spec?.example) return null;
  // kind / id 写在外面：example 是 payload，不含协议字段（与检视器同源）。
  return JSON.stringify({ kind, id, ...(spec.example as Record<string, unknown>) });
}

/** 生成一个 artifact 里的区块示例：`{ "kind": "hero", "props": {…} }`。 */
export function layoutBlockExampleJson(kind: string): string | null {
  const spec = getBlock(kind);
  if (!spec?.example) return null;
  return JSON.stringify({ kind, props: spec.example as Record<string, unknown> });
}

/**
 * 自检：每个 spec 的 example 必须能通过它自己的 schema。
 *
 * 这是"示例不会骗模型"的保证——example 写错（漏必填、字段名打错）时，
 * 模型照抄就会写出一个解析失败的块，而失败会静默降级成源码文本，
 * 很难从界面上反推原因。所以这条在开发期就要断言住。
 */
export function validateBlockExamples(): Array<{
  kind: string;
  ok: boolean;
  reason: string;
}> {
  return listBlocks().map((spec) => {
    if (!spec.example) {
      return { kind: spec.kind, ok: false, reason: "缺少 example" };
    }
    const parsed = spec.schema.safeParse(spec.example);
    return {
      kind: spec.kind,
      ok: parsed.success,
      reason: parsed.success
        ? ""
        : parsed.error.issues
            .slice(0, 2)
            .map((i) => `${i.path.join(".") || "root"} ${i.message}`)
            .join("；"),
    };
  });
}

/* ------------------------- 按需注入 ------------------------- */

/**
 * 意图 → 相关区块。
 *
 * 用关键词而不是 embedding：这里要的是"便宜且可预测"，不是"理解语义"。
 * 关键词命中不了时回落到最小集（见 DEFAULT_PAGE_KINDS），最坏结果是清单保守一点，
 * 不会出错。规则的写法刻意宽松：宁可多注入一个，也不要漏掉用户点名要的那个
 * ——用户说"加个 FAQ"时如果清单里没有 faq，他只能看到一个空白区块。
 */
const INTENT_RULES: Array<{ test: RegExp; kinds: string[] }> = [
  { test: /图片|截图|照片|画廊|图墙|界面一览|作品集/, kinds: ["gallery"] },
  { test: /指标|大数字|统计|增长|占比|数据概览/, kinds: ["stats"] },
  { test: /评价|口碑|证言|客户说|用户说|quote/i, kinds: ["testimonial"] },
  { test: /常见问题|答疑|问与答|faq/i, kinds: ["faq"] },
  { test: /价格|套餐|定价|收费|订阅方案|档位/, kinds: ["pricing-card"] },
  { test: /表格|对比|明细|参数表|逐行|清单|优缺点|哪种|区别/, kinds: ["table"] },
  { test: /趋势|走势|折线|柱状|饼图|雷达|图表|画个图|变化/, kinds: ["chart"] },
  { test: /流程|架构|结构图|示意图|关系图|拓扑/, kinds: ["canvas"] },
  { test: /页脚|footer|版权|备案|底部导航/i, kinds: ["footer"] },
  { test: /特性|功能点|优势|亮点|三列|卡片网格/, kinds: ["features"] },
  { test: /段落|正文|说明文字|介绍一段/, kinds: ["text"] },
  { test: /首屏|头部|主视觉|hero|banner/i, kinds: ["hero"] },
  { test: /按钮|引导|注册|联系我们|试用|行动号召|cta/i, kinds: ["cta"] },
];

/** 明确的"要做一整页"信号。命中才需要页面积木（LAYOUT 清单 / artifact 示例）。 */
export const PAGE_INTENT = /落地页|登陆页|官网|主页|首页|产品页|一整页|整个页面|landing|page|做个页|生成页面|宣传页/i;

/** 命中上面那个信号时铺的骨架。 */
const DEFAULT_PAGE_KINDS = ["hero", "text", "features", "cta"];

/**
 * 按用户输入挑选要注入提示词的区块。
 *
 * 两个保守设计：
 *   - 只从**当前已注册**的区块里选，扩展块被删掉后不会残留在提示词里
 *   - 有上限（默认 6）：清单越长模型越容易挑错，也越费 token
 */
export function selectLayoutBlockKinds(userText: string, limit = 6): string[] {
  const registered = new Set(
    listBlocks()
      .filter((s) => s.category === "layout")
      .map((s) => s.kind),
  );

  const text = userText ?? "";
  const matched: string[] = [];
  for (const rule of INTENT_RULES) {
    if (!rule.test.test(text)) continue;
    for (const kind of rule.kinds) {
      if (registered.has(kind) && !matched.includes(kind)) matched.push(kind);
    }
  }

  // 只有明确要做整页时才铺骨架。
  //
  // 以前"什么都没命中也铺骨架"，那是页面时代的默认值：怕模型连 hero 都不敢用。
  // 现在 Loom 的主线是回答这一段问题，用户问"天气怎么样"时给他
  // hero / features / cta 的签名，只会把模型往"干脆生成一张页面"上带。
  const wantsPage = PAGE_INTENT.test(text);
  const base = wantsPage ? DEFAULT_PAGE_KINDS : [];

  const all = [...base, ...matched].filter(
    (kind, i, arr) => registered.has(kind) && arr.indexOf(kind) === i,
  );

  // 按区块库的阅读顺序排（hero 在 footer 前），而不是按命中顺序。
  // 不在顺序表里的（例如 artifact）排到最后：indexOf 为 -1 时若不做处理，
  // 它会因为 -1 最小而排到第一位，把"页面示例"抢成 artifact。
  const rank = (k: string) => {
    const i = LAYOUT_BLOCK_ORDER.indexOf(k);
    return i === -1 ? Number.MAX_SAFE_INTEGER : i;
  };
  all.sort((a, b) => rank(a) - rank(b));

  return all.slice(0, limit);
}

/* ------------------------- 组件签名：词法预取（BM25） ------------------------- */

/**
 * 中文分词器。
 *
 * MiniSearch 默认按"非单词字符"切分，对中文等于**整句当一个词**——
 * "用户常问的问题" 和文档里的 "常见问题" 永远对不上。所以必须自己切。
 * 浏览器原生 `Intl.Segmenter` 就够用（不用引分词库），退化时走 bigram。
 */
const SEGMENTER =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh", { granularity: "word" })
    : null;

function tokenize(text: string): string[] {
  const src = text.toLowerCase();
  const out: string[] = [];

  // 英文 / 数字：按连续段取，长度 1 的丢掉（"a" 这种噪声不参与打分）。
  for (const m of src.matchAll(/[a-z0-9]+/g)) {
    if (m[0].length >= 2) out.push(m[0]);
  }

  if (SEGMENTER) {
    for (const part of SEGMENTER.segment(src)) {
      const word = part.segment.trim();
      // 单字也丢：中文里"的""了"这类字几乎出现在每个文档里，只会制造假命中。
      if (word.length >= 2 && /[一-龥]/.test(word)) out.push(word);
    }
  } else {
    // 退化：中文按 bigram 切，召回比整句好得多，代价是索引稍大。
    for (const run of src.replace(/[^一-龥]/g, " ").split(/\s+/)) {
      for (let i = 0; i + 2 <= run.length; i++) out.push(run.slice(i, i + 2));
    }
  }

  return out;
}

interface ComponentDoc {
  id: string;
  kind: string;
  label: string;
  description: string;
}

let cachedIndex: { signature: string; index: MiniSearch<ComponentDoc> } | null =
  null;

/**
 * 组件元数据的 BM25 索引。按**当前注册的 kind 列表**做缓存键：
 * 扩展块注册/注销后索引自动重建，而常规路径上只建一次（几十条文档，毫秒级）。
 */
function componentIndex(): MiniSearch<ComponentDoc> {
  const docs: ComponentDoc[] = listComponentBlockEntries().map((entry) => ({
    id: entry.kind,
    kind: entry.kind,
    label: entry.label,
    description: entry.description,
  }));
  const signature = docs.map((d) => d.id).join(",");

  if (cachedIndex?.signature === signature) return cachedIndex.index;

  const index = new MiniSearch<ComponentDoc>({
    fields: ["kind", "label", "description"],
    storeFields: ["kind"],
    tokenize,
    processTerm: (term) => term.toLowerCase(),
  });
  index.addAll(docs);
  cachedIndex = { signature, index };
  return index;
}

/**
 * 相对分数门槛：只保留"分数不低于最高分这个比例"的命中。
 *
 * 为什么是相对的：BM25 的绝对分数随文档长度和 token 长短摆动很大，
 * 但**真命中与噪声的比值**很稳定——实测"页面里再加一个常见问题 FAQ"里
 * faq 拿了 60.04，而靠"一个"这种高频词蹭上的 features / cta 只有 2.20（不到 4%）。
 * 相对门槛能把后者干净地切掉，且不随组件数量变化失效。
 */
const RELATIVE_FLOOR = 0.3;

/**
 * 用 BM25 挑"这次可能真的用得上"的组件 —— 补正则补不上的那一半。
 *
 * 正则（`INTENT_RULES`）表达的是**人工确认过的强关联**（"FAQ" → faq），精确但脆：
 * 换个说法（"用户常问的那些"）、或者扩展作者忘了登记规则，它就不响。
 * 词法检索不做理解，只做打分，靠的是**词形重叠**：只要用户输入里出现了
 * kind / label / description 里的词，就能召回，因此覆盖面天然跟着注册表走。
 *
 * 两条路取并集（`system-prompt.ts` 里做）：正则命中是"保证"，词法是"补漏"。
 *
 * @returns 最多 `limit` 个 kind，按分数降序；无重叠 / 索引异常时返回空数组（静默降级）。
 */
export function lexicalComponentPicks(userText: string, limit = 3): string[] {
  const text = (userText ?? "").trim();
  if (!text) return [];

  try {
    const hits = componentIndex().search(text, {
      prefix: true,
      fuzzy: 0.2,
      boost: { kind: 3, label: 2 },
    });
    if (hits.length === 0) return [];

    // 分数是降序的，第一名的分数量级就代表了"这次真的有命中"。
    const floor = hits[0].score * RELATIVE_FLOOR;
    return hits
      .filter((hit) => hit.score >= floor)
      .slice(0, limit)
      .map((hit) => String(hit.kind ?? hit.id))
      .filter(Boolean);
  } catch (e) {
    // 预取是"锦上添花"，不是主路径：任何异常都退化成"只有正则命中"，
    // 绝不让提示词生成失败。
    console.error("[block-examples] 组件词法检索失败，回落到纯正则：", e);
    return [];
  }
}
