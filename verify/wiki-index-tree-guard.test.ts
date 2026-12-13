/**
 * 统一索引树架构守卫（docs/04-知识区与Wiki/Wiki统一索引树方案.md §十二）。
 *
 *   npx vitest run verify/wiki-index-tree-guard.test.ts
 *
 * 这些断言不测行为，只锁「口径不能再分裂」：
 *   1. `WikiIndexNode` 只能由读模型 / 导航写路径 / 回填 IO 访问；
 *   2. 节点类型判断只能来自 taxonomy，页面不许再写 docKind 字面量；
 *   3. 页面 / 组件不得自己建树，必须经 `loadWikiIndexTree` 读模型；
 *   4. 全局快照只接收统一树，不得回到 TopicCategory、不得用 take 截断；
 *   5. 阅读树、首页目录、搜索路径与快照必须消费同一个树读模型。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { check } from "./_harness";

/** 递归收集目录下所有源文件（相对路径统一用 `/`，便于跨平台比较）。 */
function collect(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collect(full, out);
    else out.push(full.replace(/\\/g, "/"));
  }
  return out;
}

const SRC_FILES = collect("src").filter((file) => /\.(ts|tsx)$/.test(file));
const source = (file: string): string => readFileSync(file, "utf8");

// ── 1. 导航关系表的唯一访问面 ────────────────────────────────────────
// 页面、组件、API 都从读模型拿树；直接查关系行会让统计与降级各走一套。
const WIKI_NODE_ALLOWED = new Set([
  "src/lib/wiki/load-index-tree.ts", // 读模型（唯一查询入口）
  "src/lib/wiki/index-navigation.ts", // 导航写路径（事务内校验 + 移动/排序）
  "src/lib/wiki/index-tree-backfill-io.ts", // 首次回填幂等落库
]);
const nodeAccess = SRC_FILES.filter(
  (file) =>
    !WIKI_NODE_ALLOWED.has(file) &&
    /prisma\.wikiIndexNode|tx\.wikiIndexNode/.test(source(file)),
);
check(
  "WikiIndexNode 只在读模型 / 导航写路径 / 回填 IO 中访问",
  nodeAccess.length === 0,
  `越界访问：${nodeAccess.join("、")}`,
);

// 白名单必须真实存在：文件改名后不能留下僵尸豁免。
const missingAllowed = [...WIKI_NODE_ALLOWED].filter(
  (file) => !SRC_FILES.includes(file),
);
check(
  "WikiIndexNode 访问白名单没有僵尸条目",
  missingAllowed.length === 0,
  `白名单里不存在的文件：${missingAllowed.join("、")}`,
);

// 移动 / 环校验只能调用纯树领域函数：事务里另写一套会让写读两边判定分叉。
const navigationService = source("src/lib/wiki/index-navigation.ts");
check(
  "导航写路径的移动与环校验调用 validateWikiNodeMove",
  /validateWikiNodeMove/.test(navigationService),
  "index-navigation 必须复用 index-tree 的移动校验",
);

// 来源声明仍归 sources.ts 校准：索引树模块只读不写，避免出现第二份来源事实。
const loaderSource = source("src/lib/wiki/load-index-tree.ts");
check(
  "索引树读模型只读来源声明，不写文档",
  !/prisma\.document\.(create|update|delete)|prisma\.\$transaction/.test(loaderSource),
  "sourceDocIds 的写入与校准仍归 sources.ts",
);

// ── 2. 自动归位只出计划，不建索引 ────────────────────────────────────
// 「索引是比主题高一层的分类」：自动路径若建索引，索引会退化成第二套文件树。
const autoPlace = source("src/lib/wiki/index-auto-place.ts");
check(
  "自动归位判定不写库、不建索引",
  !/from "@\/lib\/db"|prisma\.|createDoc|document\.create/.test(autoPlace),
  "自动归位只能是纯函数计划，落库走 index-navigation",
);

// 结构工作台视图模型只能投影统一树，不得自己建树或查关系行。
const structureView = source("src/lib/wiki/index-structure.ts");
check(
  "结构工作台视图模型保持纯函数，不查库、不建树",
  !/from "@\/lib\/db"|prisma\.|buildWikiIndexTree/.test(structureView),
  "视图模型只消费 WikiNavigationTree，取数交给 load-index-structure",
);

// ── 3. 节点类型判断只来自 taxonomy ───────────────────────────────────
// `isIndexDoc` / `isTopicDoc` / `INDEX_DOC_KIND` 是唯一来源；字面量会让
// 将来类型改名时 tsc 不报错、只静默漏判。
const DOC_KIND_LITERAL = /docKind\s*(?:===|!==|:)\s*["'](?:index|synthesis)["']/;
const literalOffenders = SRC_FILES.filter(
  (file) =>
    file !== "src/lib/documents/taxonomy.ts" && DOC_KIND_LITERAL.test(source(file)),
);
check(
  "docKind 的 index / synthesis 字面量只允许出现在 taxonomy",
  literalOffenders.length === 0,
  `请改用 isIndexDoc / isTopicDoc / INDEX_DOC_KIND：${literalOffenders.join("、")}`,
);

// ── 4. 页面与组件不得自己建树 ────────────────────────────────────────
const treeBuilders = SRC_FILES.filter(
  (file) =>
    (file.startsWith("src/app/") || file.startsWith("src/components/")) &&
    /buildWikiIndexTree/.test(source(file)),
);
check(
  "页面 / 组件只消费读模型，不直接调用 buildWikiIndexTree",
  treeBuilders.length === 0,
  `自行建树：${treeBuilders.join("、")}`,
);

// 建树算法保持纯函数：有 IO 就会绕开权限闸与可见性校准。
const pureTree = source("src/lib/wiki/index-tree.ts");
check(
  "index-tree.ts 保持纯函数（无 prisma / db 访问）",
  !/from "@\/lib\/db"|prisma\./.test(pureTree),
  "建树算法不允许直接访问数据库",
);

// 读模型全量取导航关系：固定 take 会把统计和树本身一起截断。
const loader = source("src/lib/wiki/load-index-tree.ts");
check(
  "load-index-tree 不对导航关系与节点文档使用固定 take",
  !/take\s*:/.test(loader),
  "导航完整性与统计不能基于截断结果",
);

// ── 5. 全局快照只接收统一树 ──────────────────────────────────────────
const snapshot = source("src/lib/wiki/index-page.ts");
check(
  "索引快照不依赖 TopicCategory / 分类派生",
  !/TopicCategory/.test(snapshot) && !/from "\.\/topics"/.test(snapshot),
  "快照只接收 WikiNavigationTree",
);
check(
  "索引快照不直接读库、不解析正文",
  !/from "@\/lib\/db"|prisma\./.test(snapshot) && !/\.content\b/.test(snapshot),
  "快照输入是树，不是文档正文",
);

// ── 6. 各视图消费同一个读模型 ────────────────────────────────────────
// 树之外再写一条派生路径，就是本方案要消灭的「同内容不同层级」。
const consumers: Array<{ file: string; marker: RegExp; label: string }> = [
  {
    file: "src/lib/documents/reader-tree.ts",
    marker: /WikiNavigationTree/,
    label: "阅读左栏",
  },
  {
    file: "src/lib/wiki/index-nav.ts",
    marker: /WikiNavigationTree/,
    label: "Wiki 首页目录",
  },
  {
    file: "src/lib/wiki/index-page.ts",
    marker: /WikiNavigationTree/,
    label: "全局索引快照",
  },
  {
    file: "src/app/docs/wiki/search/page.tsx",
    marker: /buildIndexPathsByDocId[\s\S]*loadWikiIndexTree|loadWikiIndexTree[\s\S]*buildIndexPathsByDocId/,
    label: "Wiki 搜索路径",
  },
  {
    file: "src/app/docs/wiki/page.tsx",
    marker: /buildWikiIndexNav\(navigation\)/,
    label: "Wiki 首页装配",
  },
  {
    file: "src/app/docs/[id]/page.tsx",
    marker: /WikiIndexChildren/,
    label: "索引页正文外目录",
  },
  {
    file: "src/app/docs/wiki/structure/page.tsx",
    marker: /loadWikiStructure/,
    label: "目录结构工作台",
  },
];
const consumerOffenders = consumers
  .filter(({ file, marker }) => !marker.test(source(file)))
  .map(({ file, label }) => `${label}（${file}）`);
check(
  "阅读左栏 / 首页目录 / 快照 / 搜索路径 / 索引页目录共用统一树",
  consumerOffenders.length === 0,
  `未消费统一树：${consumerOffenders.join("、")}`,
);

// 阅读投影不得再出现「分类建树」：标签 / 文件夹只能做筛选与回填。
const readerTree = source("src/lib/documents/reader-tree.ts");
check(
  "阅读树不从分类 / 标签重建层级",
  !/TopicCategory/.test(readerTree) && !/from "@\/lib\/wiki\/topics"/.test(readerTree),
  "主题归属只能来自 WikiIndexNode + sourceDocIds",
);
