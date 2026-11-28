/**
 * 任务 5a（成功率工程）自检：纯逻辑，不需要 API Key。
 *
 *   npx vitest run verify/prompt-engineering.test.ts
 *
 * 覆盖：
 *   1. 每个块的 example 必须能通过它自己的 schema（示例不能骗模型）
 *   2. 提示词里的示例 JSON 必须真的能解析成块（few-shot 教的是对的）
 *   3. 区块清单按需注入：按输入裁剪，且数量有上限
 *   4. 提示词里有"禁止裸 JSON"条款（用户撞到的那类失误的兜底）
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { listBlocks } from "../src/lib/extensions/registry";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { describeLayoutBlocks } from "../src/lib/chat/block-catalog";
import {
  blockExampleJson,
  lexicalComponentPicks,
  selectLayoutBlockKinds,
  validateBlockExamples,
} from "../src/lib/chat/block-examples";
import { buildChatSystemPrompt } from "../src/lib/chat/system-prompt";

import { check } from "./_harness";

ensureExtensions();

// ── 1. 示例必须通过自己的 schema ────────────────────────────────
const validated = validateBlockExamples();
const bad = validated.filter((r) => !r.ok);
check(
  `${validated.length} 个块的 example 都通过自己的 schema`,
  bad.length === 0,
  bad.map((b) => `${b.kind}: ${b.reason}`).join(" | "),
);

// ── 2. 示例必须真的能解析成块 ───────────────────────────────────
// 这一条是 few-shot 的底线：模型照抄示例，抄出来的必须是块而不是源码文本。
for (const kind of ["chart", "canvas", "table", "form"]) {
  const json = blockExampleJson(kind);
  const blocks = json ? parseBlocks(`\`\`\`${kind}\n${json}\n\`\`\``) : [];
  check(
    `\`\`\`${kind} 的示例能解析成 ${kind} 块`,
    blocks.length === 1 && blocks[0].kind === kind,
    blocks.map((b) => b.kind).join(","),
  );
}

// ── 3. 按需注入 ────────────────────────────────────────────────
const CASES: Array<{
  text: string;
  must: string[];
  mustNot?: string[];
}> = [
  { text: "帮我做一个产品落地页，要有首屏和引导注册", must: ["hero", "cta"], mustNot: ["faq", "gallery"] },
  { text: "页面里再加一个常见问题 FAQ", must: ["faq"] },
  { text: "对比自建和采购的成本与周期", must: ["table"] },
  { text: "画个图看看最近半年的趋势", must: ["chart"] },
  { text: "我想放一排大数字做信任背书", must: ["stats"] },
  { text: "放几张产品截图", must: ["gallery"] },
];

for (const c of CASES) {
  const kinds = selectLayoutBlockKinds(c.text);
  check(
    `「${c.text.slice(0, 14)}…」→ ${kinds.join(",")}`,
    c.must.every((k) => kinds.includes(k)) &&
      (c.mustNot ?? []).every((k) => !kinds.includes(k)),
  );
}

const all = listBlocks().filter((s) => s.category === "layout").length;
const plain = selectLayoutBlockKinds("今天天气怎么样");
// 页面不再是主线：普通提问不该再拿到 hero / features / cta 这类页面积木，
// （老行为是"什么都没命中也铺骨架"，那会把模型往"干脆生成一张页面"上带）。
check(
  "普通问答不注入页面积木",
  plain.length === 0,
  `${plain.length}/${all}：${plain.join(",")}`,
);
check(
  "明确要做页面时才铺骨架",
  selectLayoutBlockKinds("给我一个官网 landing page").length > 0,
  selectLayoutBlockKinds("给我一个官网 landing page").join(","),
);
check(
  "注入数量有上限",
  selectLayoutBlockKinds(
    "落地页 首屏 特性 大数字 常见问题 评价 图片 页脚 表格 图表 价格",
  ).length <= 6,
);

// ── 4. 提示词本身 ──────────────────────────────────────────────
const prompt = buildChatSystemPrompt("帮我做一个产品落地页");
check(
  '提示词里有"不要把 JSON 直接写在正文里"',
  prompt.includes("不要把 JSON 直接写在正文里"),
);
check(
  "提示词里的区块清单是裁剪过的（不是全部）",
  !prompt.includes("- faq（常见问题）"),
);
check(
  "artifact 示例用的区块就在清单里",
  selectLayoutBlockKinds("帮我做一个产品落地页").some(
    (k) => prompt.includes(`"kind":"${k}","props"`),
  ),
);

// ── 4b. 第 4 节按需给示例（瘦身）──────────────────────────────
// 以前 5 类围栏的完整 JSON 示例无条件全给（占提示词一半），现在只给命中的那几类。
const chartExample = blockExampleJson("chart")!;
const formExample = blockExampleJson("form")!;
const tableExample = blockExampleJson("table")!;
const chartPrompt = buildChatSystemPrompt("画个图看看最近半年的趋势");

check("命中 chart → 给完整示例", chartPrompt.includes(chartExample));
check(
  "没命中的 kind 只留一行摘要，不再给完整示例",
  !chartPrompt.includes(formExample) && chartPrompt.includes("info string 写 form"),
);
check(
  "没命中的 kind 摘要里点明了 info string（模型仍知道有这条路）",
  chartPrompt.includes("（info string 写 form）"),
);

// 保底：什么都没命中时不能一个示例都没有，否则模型连围栏长什么样都没见过
const idlePrompt = buildChatSystemPrompt("今天天气怎么样");
check(
  "保底：普通提问仍给 table + chart 的完整示例",
  idlePrompt.includes(chartExample) && idlePrompt.includes(tableExample),
);
check(
  "瘦身生效：明确要页面时提示词明显变短",
  // 2026-11-06：4600 → 4760。注册表新增 scene3d 块（docs/Three.js三维能力方案.md）：
  // 组件索引行 + 围栏摘要行"永远全给"是设计行为（scene3d 已进 FENCE_DOCS，
  // 但完整示例只在命中 3D 意图时注入，保底仍只有 table + chart）。
  // 2026-11-07：4760 → 4800。scene3d 体素扩展（docs/scene3d体素结构扩展方案.md）：
  // description 增补体素句 → 索引行 +5 字，合法增量。
  // 2026-11-15：4800 → 5300。P2 引用来源块（docs/上下文系统设计.md §5.3）：
  // source 的完整示例刻意恒注入（system prompt 是客户端组装的，服务端是否
  // 注入了【用户上下文】它看不见，等命中再教就来不及）→ FENCE_DOCS 一条 +
  // 完整示例约 +310 字，合法增量。rules 里的"没有【用户上下文】别发"硬约束
  // 保证这个恒定成本不会引发误用。
  // 2026-11-16：5300 → 5400。世界块批 1 的线上翻车修复（docs/世界块能力方案.md
  // §十三）：用户说"两个房间、客厅和厨房、中间有门连通"时意图词表一个都没命中，
  // 模型只看到 brief 一行就画成单块双房纯展示。修法里 brief（+9 字）与
  // 3D 的 description（+约 55 字）都是**永远全给**的路牌，属合法增量；
  // 完整示例仍只在命中时注入，保底仍只有 table + chart。
  // 2026-11-16（同日第二次）：5400 → 5600。"AI 说改好了但没重发块"的第二次翻车：
  // 产出契约（改块两分法：块内小改 vs 结构变了必须重发围栏）进 INTERACTION，
  // 约 +150 字。这是**产出契约**，按需注入就晚了（要看到用户的"更改"请求才知道
  // 该讲），所以放恒定段，属合法增量。
  // 2026-11-16（同日第三次）：5600 → 5700。又一轮翻车（用户贴的块：JSON 少引号 +
  // doors.at 写成 xyz 三元组）：两处新增都是**产出契约**——"scene3d / canvas 没有
  // emit 工具，必须手写围栏"与"at 只有两个数"——按需注入就晚了（等模型写坏了才讲
  // 已经来不及），所以放恒定段，约 +70 字，属合法增量。
  // 2026-11-28：5700 → 5900。白板块（docs/画板方案.md）：FENCE_DOCS 一条（约 +90 字，
  // 含"递空画板 + 看图行为"两句话）+ 工具清单加 emit_whiteboard，属合法增量。
  prompt.length < 5900,
  `${prompt.length} 字`,
);

const componentExample = blockExampleJson("component")!;
check(
  "命中组件时 component 围栏的完整示例仍在",
  prompt.includes(componentExample),
);

// ── 5. 新定位：页面不再是主线，富交互与扩展块要写进提示词 ────────
const plainPrompt = buildChatSystemPrompt("今天天气怎么样");
check(
  "普通提问时提示词里没有整页提案那一节",
  !plainPrompt.includes("整页提案"),
);
check(
  "明确要页面时才有整页提案那一节",
  prompt.includes("整页提案"),
);
check(
  "提示词讲清了块是能点能改的（富交互）",
  plainPrompt.includes("就地编辑") && plainPrompt.includes("点某一行追问"),
);
check(
  "改块的两条路写清了：块内小改 vs 结构变了必须重发围栏（2026-11-16 线上翻车回归）",
  plainPrompt.includes("结构变了") && plainPrompt.includes("必须重新完整写出围栏"),
);
check(
  "注册过的扩展块进了组件清单",
  plainPrompt.includes("已注册的组件") && plainPrompt.includes("pricing-card"),
);

// 组件清单按需注入：命中意图的那个给 props 签名，没命中的只留索引行
const faqPrompt = buildChatSystemPrompt("页面里再加一个常见问题 FAQ");
check(
  "命中意图的组件才给完整 props 签名",
  /- faq｜[^\n]*\n {2}props：/.test(faqPrompt) &&
    !/- cta｜[^\n]*\n {2}props：/.test(faqPrompt),
);
// 索引行仍要在（否则模型会编造 kind），但没命中的那些不能带签名
check(
  "没命中的组件仍保留索引行、且没有签名",
  /- cta｜[^\n]+/.test(faqPrompt) && !/- cta｜[^\n]*\n {2}props：/.test(faqPrompt),
);

// ── 6. 兜底条款：没给签名的 kind 不许用（设计文档 Phase 0）────────
check(
  "提示词里有「按签名完整性降级」那一节",
  plainPrompt.includes("组件使用规则：按签名完整性降级"),
);
check(
  "兜底条款三条路径都在：带签名可用 / 无签名禁用 / 清单外禁用",
  plainPrompt.includes("不要凭名字猜 props") &&
    plainPrompt.includes("未注册的组件"),
);
check(
  "兜底条款点明了无签名时的降级去向（Markdown 或完整示例围栏）",
  /没有 props 签名[\s\S]{0,200}改用 Markdown/.test(plainPrompt),
);
check(
  "兜底条款写明了猜错的失效形态（静默退化成源码文本）",
  plainPrompt.includes("退化成源码文本"),
);

// 同一份提示词按「本轮有没有工具」分两版（设计文档 Phase 1）
const withTools = buildChatSystemPrompt("今天天气怎么样", true);
check(
  "有工具时：允许先 describe_component 取签名再 emit_component",
  withTools.includes("先调 describe_component") &&
    withTools.includes("emit_component 会在服务端校验"),
);
check(
  "无工具时：同一节改成禁用 + 降级（不许提「先去取签名」这条路）",
  !plainPrompt.includes("先调 describe_component") &&
    plainPrompt.includes("不要用，更不要凭名字猜 props"),
);

// ── 7. 词法预取（BM25）：与正则取并集（策略 Phase 2）───────
const englishNaming = "add a testimonial section";
check(
  "正则漏掉的英文点名，词法能补上",
  selectLayoutBlockKinds(englishNaming).length === 0 &&
    lexicalComponentPicks(englishNaming).includes("testimonial"),
  `正则=[${selectLayoutBlockKinds(englishNaming).join(",")}] 词法=[${lexicalComponentPicks(englishNaming).join(",")}]`,
);
check(
  "错字也能召回（fuzzy）",
  lexicalComponentPicks("常见为题也整理一下").includes("faq"),
);
check(
  "词法补到的签名真的进了提示词",
  /- testimonial｜[^\n]*\n {2}props：/.test(buildChatSystemPrompt(englishNaming)),
);

const faqLexical = lexicalComponentPicks("页面里再加一个常见问题 FAQ");
check(
  "相对阈值切掉蹭词的噪声（不给 features / cta）",
  faqLexical.includes("faq") &&
    !faqLexical.includes("features") &&
    !faqLexical.includes("cta"),
  faqLexical.join(","),
);
check(
  "无关输入不召回（BM25 没有重叠 token 就是空）",
  lexicalComponentPicks("今天天气怎么样").length === 0,
);

// 体积对比
const full = describeLayoutBlocks();
const part = describeLayoutBlocks(selectLayoutBlockKinds("帮我做一个产品落地页"));
console.log(
  `\n区块清单体积：全量 ${full.length} 字 → 按需 ${part.length} 字（省 ${Math.round((1 - part.length / full.length) * 100)}%）`,
);
console.log(`提示词总长：${prompt.length} 字`);

// 两路预取对比：词法到底补了什么（策略 Phase 2 的观察窗口）
console.log("\n两路预取对比（正则 / 词法）：");
for (const sample of [
  "用户常问的那些整理一下",
  "add a testimonial section",
  "页面里再加一个常见问题 FAQ",
  "今天天气怎么样",
]) {
  const byRule = selectLayoutBlockKinds(sample);
  const byLexical = lexicalComponentPicks(sample);
  console.log(
    `  ${sample}\n    正则=[${byRule.join(",") || "-"}]  词法=[${byLexical.join(",") || "-"}]`,
  );
}