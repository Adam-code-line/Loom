import MiniSearch from "minisearch";
import { getBlock, listBlocks } from "@/lib/extensions/registry";
import { LAYOUT_BLOCK_ORDER } from "@/components/blocks";
import { listComponentBlockEntries } from "@/lib/chat/block-catalog";
// 分词器在 P2 抽到了 `lib/search/tokenize.ts`：文档检索用同一套切法，
// 两处各写一份迟早会出现"提示词能匹配、搜索匹配不上"。
import { tokenize } from "@/lib/search/tokenize";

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
    // 内部块（解析器产物）不是模型写的，不该有 example，也跳过自检
    if (spec.internal) return { kind: spec.kind, ok: true, reason: "" };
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
  // 3D 意图（scene3d 块，docs/Three.js三维能力方案.md §2.4）：
  // 词要落在"用户真会这么说三维"上；"结构图"已是 canvas，这里收"立体/3D/具体事物"。
  // "分子"会误中"分子公司"之类，但按本表"宁可多注入"的既定取舍，接受。
  // 2026-11-07 体素扩展（docs/scene3d体素结构扩展方案.md §三）增词：
  // 建筑/城堡/塔/像素/体素/方块/积木/堆积——"方块"误中"方块字"的概率极低，接受。
  {
    test: /3d|三维|立体|双螺旋|分子|原子|晶格|晶体|太阳系|行星|公转|星系|几何体|几何模型|空间结构|机械结构|建筑|城堡|塔|像素|体素|方块|积木|堆积/i,
    kinds: ["scene3d"],
  },
  // 游戏意图（G1，docs/游戏块能力方案.md）：可玩场景是 scene3d 的交互扩展，
  // 不另立 kind——命中后走同一份 scene3d 完整示例 + controls 写法。
  // "游戏"单独收会有"游戏行业分析"这类误中，按本表"宁可多注入"的取舍接受。
  // （玩法层 rules——收集/计分/限时——2026-11-16 下线，"收集/金币"类词不再
  // 命中：注入教学里没有的东西只会把模型往不存在的字段上带。）
  {
    test: /小游戏|可玩|操控|走动|闯关|迷宫|跑酷|游戏场景|移动的角色|控制.*角色|角色.*移动|玩法/i,
    kinds: ["scene3d"],
  },
  // 室内 / 多房间世界（docs/世界块能力方案.md §五）：线上真实翻车——
  // "做一个有两个房间的世界，客厅和厨房，中间有门连通"一个词都不命中，
  // 完整示例没注入，模型只看到 brief 一行"可旋转的 3D 模型"，于是画成
  // 单块双房 + 纯展示（没有 controls，走不动）。这一条就是补那个缺口。
  // "世界"不单收（"世界格局/世界史"误中率高）；室内设计类命中 scene3d 无害。
  {
    test: /室内|客厅|厨房|卧室|走廊|大厅|屋子|房屋|户型|一间房|两间房|三间房|多房间|房间.*连通|门.*连通|连通.*门|推门|走进去|穿过.*门|门.*通向/i,
    kinds: ["scene3d"],
  },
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
