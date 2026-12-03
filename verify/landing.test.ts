/**
 * 首页（Landing）自检：纯逻辑，不需要 API Key。
 *
 *   npx vitest run verify/landing.test.ts
 *
 * 覆盖（P5 重写）：
 *   1. 知识织锦演示图自洽：节点 id 唯一、边的两端都存在、坐标在画布内；
 *   2. 文案字段不为空（缺字段会渲染出空白区块，很难看出来）；
 *   3. 链接都指向站内已有路由；
 *   4. 首页数字不写死在数据文件里（那是 registryStats 的职责）；
 *   5. 旧展示组件（LiveDemo / 3D 场景 / 块墙）已退役、不被首页引用，
 *      但对话页演示 Provider 的剧本仍然完好（两件事分开守）。
 *
 * 这个脚本存在的理由：首页是**最容易被遗忘同步**的地方。
 * 结构改了、组件删了，没有任何类型错误会提醒你去改首页——只有这个断言会。
 */
import { existsSync, readFileSync } from "node:fs";

import { landing } from "../src/content/landing";
import { SHOWCASE_LINES, TABLE_OUTRO_LINES } from "../src/content/demo-script";

import { check } from "./_harness";

// ── 1. 知识织锦演示图自洽 ──────────────────────────────────────
const { nodes, links } = landing.weave;
const ids = new Set(nodes.map((n) => n.id));

check("织锦节点非空且 id 唯一", nodes.length > 0 && ids.size === nodes.length, `${nodes.length} 个节点`);

const badLinks = links.filter((l) => !ids.has(l.source) || !ids.has(l.target) || l.source === l.target);
check(
  "织锦的每条边两端都存在且不自连",
  badLinks.length === 0 && links.length > 0,
  badLinks.map((l) => `${l.source}→${l.target}`).join("、"),
);

check(
  "织锦节点坐标都在画布内（0–1）",
  nodes.every((n) => n.x > 0 && n.x < 1 && n.y > 0 && n.y < 1),
);

const isolated = nodes.filter(
  (n) => !links.some((l) => l.source === n.id || l.target === n.id),
);
check(
  "每个节点至少有一条连线（演示图不该有孤点）",
  isolated.length === 0,
  isolated.map((n) => n.label).join("、"),
);

check(
  "织锦边的类型只有三种（引用 / 标签 / 相似）",
  links.every((l) => ["cite", "tag", "similar"].includes(l.type)),
);

// ── 2. 文案字段完整 ────────────────────────────────────────────
const empties: string[] = [];
function requireText(path: string, value: string | undefined): void {
  if (!value || !value.trim()) empties.push(path);
}

requireText("hero.eyebrow", landing.hero.eyebrow);
requireText("hero.subtitle", landing.hero.subtitle);
requireText("hero.canvasCaption", landing.hero.canvasCaption);
requireText("hero.canvasHint", landing.hero.canvasHint);
landing.hero.titleLines.forEach((line, i) => requireText(`hero.titleLines[${i}]`, line));
landing.steps.items.forEach((s, i) => {
  requireText(`steps[${i}].kicker`, s.kicker);
  requireText(`steps[${i}].title`, s.title);
  requireText(`steps[${i}].desc`, s.desc);
});
requireText("weave.title", landing.weave.title);
requireText("weave.desc", landing.weave.desc);
requireText("weave.hint", landing.weave.hint);
requireText("agent.kicker", landing.agent.kicker);
requireText("agent.title", landing.agent.title);
requireText("agent.desc", landing.agent.desc);
landing.agent.points.forEach((p, i) => {
  requireText(`agent.points[${i}].title`, p.title);
  requireText(`agent.points[${i}].desc`, p.desc);
});
requireText("registry.title", landing.registry.title);
requireText("registry.desc", landing.registry.desc);
requireText("cta.title", landing.cta.title);
requireText("footer.tagline", landing.footer.tagline);

check("文案字段没有空值", empties.length === 0, empties.join("、"));

check(
  "三步主线：产生 → 沉淀 → 复用",
  landing.steps.items.length === 3 &&
    new Set(landing.steps.items.map((s) => s.kicker)).size === 3,
  landing.steps.items.map((s) => s.kicker).join("、"),
);

check(
  "Agent 一节至少四个能力点且标题互不重复",
  landing.agent.points.length >= 4 &&
    new Set(landing.agent.points.map((p) => p.title)).size === landing.agent.points.length,
  `${landing.agent.points.length} 个`,
);

// ── 3. 链接都是站内路由 ────────────────────────────────────────
const allLinks = [
  ...landing.header.nav,
  landing.header.cta,
  landing.hero.primary,
  landing.hero.secondary,
  landing.weave.cta,
  landing.cta.primary,
  landing.cta.secondary,
  ...landing.footer.links,
];
const outsideLinks = allLinks.filter((l) => !l.href.startsWith("/"));
check(
  "链接都指向站内路由",
  outsideLinks.length === 0,
  outsideLinks.map((l) => l.href).join("、"),
);

// ── 4. 首页数字不写死在数据文件里 ──────────────────────────────
// 数量随扩展增减，写进数据文件就一定会过期。这里扫一遍整个文案串，
// 出现"N 个块 / N 个模型"这类写死的数字就报错。
const serialized = JSON.stringify(landing);
const hardcoded = serialized.match(/"[^"]*\d+\s*(个|块|个模型|个主题|个工具)[^"]*"/g);
check(
  "文案里没有写死扩展数量（应由 registryStats 实时读）",
  !hardcoded,
  hardcoded?.join("、"),
);

// ── 5. 旧展示线已退役，但演示 Provider 的剧本仍然完好 ──────────
const retired = [
  "src/components/landing/LiveDemo.tsx",
  "src/components/landing/Scene3dShowcase.tsx",
  "src/components/landing/LiveBlockCard.tsx",
  "src/lib/hooks/use-demo-stream.ts",
];
check(
  "旧首页演示组件已删除（P5：交互演示换成织机画布）",
  retired.every((p) => !existsSync(p)),
);

const pageSrc = readFileSync("src/app/page.tsx", "utf8");
check(
  "首页接的是织机画布 + 实时注册表数字",
  pageSrc.includes("LoomHero") &&
    pageSrc.includes("KnowledgeWeave") &&
    pageSrc.includes("registryStats()") &&
    !pageSrc.includes("LiveDemo") &&
    !pageSrc.includes("LiveBlockCard") &&
    !pageSrc.includes("Scene3dShowcase"),
);

check(
  "对话页演示剧本仍覆盖五类块且无 artifact 围栏",
  SHOWCASE_LINES.length > 0 &&
    TABLE_OUTRO_LINES.length > 0 &&
    SHOWCASE_LINES.join("\n").includes("\n```chart") &&
    SHOWCASE_LINES.join("\n").includes("\n```canvas") &&
    SHOWCASE_LINES.join("\n").includes("\n```component") &&
    !SHOWCASE_LINES.join("\n").includes("```artifact"),
);

console.log(`\n织锦演示：${nodes.length} 个节点 / ${links.length} 条边`);
