/**
 * 首页（Landing）数据自检：纯逻辑，不需要 API Key。
 *
 *   npx vitest run verify/landing.test.ts
 *
 * 覆盖：
 *   1. 数据文件里展示的每一个块 kind，都在 Registry 里真实注册过
 *      （否则首页会宣传一个不存在的块，或块被删了首页还挂着）
 *   2. 文案字段不为空、不重复（缺字段会渲染出空白区块，很难看出来）
 *   3. 链接都指向站内已有路由
 *   4. 首页数字不写死在数据文件里（那是 registryStats 的职责）
 *
 * 这个脚本存在的理由：首页是**最容易被遗忘同步**的地方。
 * 块新增/删除时，没有任何类型错误会提醒你去改首页——只有这个断言会。
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { listBlocks } from "../src/lib/extensions/registry";
import { landing } from "../src/content/landing";

import { check } from "./_harness";

ensureExtensions();

// ── 1. 块 kind 必须真实存在 ────────────────────────────────────
const registered = new Set(listBlocks().map((b) => b.kind));
const showcase = landing.blocks.items;

const missing = showcase.filter((b) => !registered.has(b.kind));
check(
  `首页展示的 ${showcase.length} 个块都已注册`,
  missing.length === 0,
  missing.length > 0 ? `未注册：${missing.map((b) => b.kind).join("、")}` : [...registered].length + " 个已注册块",
);

check(
  "块 kind 没有重复",
  new Set(showcase.map((b) => b.kind)).size === showcase.length,
);

// ── 2. 文案字段完整 ────────────────────────────────────────────
const empties: string[] = [];
function requireText(path: string, value: string | undefined): void {
  if (!value || !value.trim()) empties.push(path);
}

requireText("hero.eyebrow", landing.hero.eyebrow);
requireText("hero.subtitle", landing.hero.subtitle);
requireText("hero.placeholder", landing.hero.placeholder);
requireText("hero.cta", landing.hero.cta);
landing.hero.titleLines.forEach((line, i) => requireText(`hero.titleLines[${i}]`, line));
requireText("hero.demoTabs.stream", landing.hero.demoTabs.stream);
requireText("hero.demoTabs.scene3d", landing.hero.demoTabs.scene3d);
requireText("hero.demoTabs.voxel", landing.hero.demoTabs.voxel);
requireText("hero.scene3dPrompt", landing.hero.scene3dPrompt);
requireText("hero.scene3dHint", landing.hero.scene3dHint);
requireText("hero.voxelPrompt", landing.hero.voxelPrompt);
requireText("hero.voxelHint", landing.hero.voxelHint);
landing.capabilities.forEach((c, i) => {
  requireText(`capabilities[${i}].title`, c.title);
  requireText(`capabilities[${i}].desc`, c.desc);
});
showcase.forEach((b, i) => {
  requireText(`blocks[${i}].label`, b.label);
  requireText(`blocks[${i}].desc`, b.desc);
});
landing.flow.steps.forEach((s, i) => {
  requireText(`flow[${i}].title`, s.title);
  requireText(`flow[${i}].desc`, s.desc);
});
requireText("registry.title", landing.registry.title);
requireText("registry.desc", landing.registry.desc);
requireText("cta.title", landing.cta.title);
requireText("footer.tagline", landing.footer.tagline);

check("文案字段没有空值", empties.length === 0, empties.join("、"));

check(
  "三栏能力各有标题且互不重复",
  landing.capabilities.length === 3 &&
    new Set(landing.capabilities.map((c) => c.title)).size === 3,
  landing.capabilities.map((c) => c.title).join("、"),
);

check(
  "工作流步骤编号连续展示（4 步）",
  landing.flow.steps.length === 4,
  `${landing.flow.steps.length} 步`,
);

// ── 3. 链接都是站内路由 ────────────────────────────────────────
const links = [
  ...landing.header.nav,
  landing.header.cta,
  landing.cta.primary,
  landing.cta.secondary,
  ...landing.footer.links,
];
const badLinks = links.filter((l) => !l.href.startsWith("/"));
check("链接都指向站内路由", badLinks.length === 0, badLinks.map((l) => l.href).join("、"));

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

console.log(`\n已注册块：${[...registered].join("、")}`);
console.log(`首页展示：${showcase.map((b) => b.kind).join("、")}`);