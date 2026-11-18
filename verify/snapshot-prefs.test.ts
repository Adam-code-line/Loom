/**
 * 快照冻结偏好（块个性化定制方案 §6，期⑤第一笔）回归。
 *
 * 纪律：DB 依赖层（freezeBlockPrefsJson）靠发布路由的接线断言锁住，
 * 行为断言只覆盖纯函数（parseFrozenPrefs 的"不信任存储内容"降级）与
 * 关键静态接线（schema 列 / 发布冻结 / 分享页注入 / store 冻结门）。
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { parseFrozenPrefs } from "../src/lib/preferences/server";

function check(msg: string, cond: boolean) {
  if (!cond) throw new Error(`FAIL: ${msg}`);
  console.log(`  ok ${msg}`);
}

describe("快照冻结偏好 §6", () => {
  it("parseFrozenPrefs 行为：只收 block: scope 的对象值，坏 json / 非 block / 数组值全滤", () => {
    // 正常形状：block scope + 对象值。
    const good = parseFrozenPrefs(JSON.stringify({
      "block:chart": { defaults: { chartType: "bar" }, enabled: true },
      "block:scene3d": { palette: ["brand-600"] },
    }));
    check("block scope 对象值全保留", Object.keys(good).length === 2);
    check("偏好体原样透传", (good["block:chart"] as { defaults?: unknown }).defaults !== undefined);

    // 不信任存储内容：appearance 不冻结（环境主题是访客自己的）、数组值滤掉。
    const mixed = parseFrozenPrefs(JSON.stringify({
      appearance: { palette: "ember" },
      "block:canvas": [1, 2, 3],
      "block:chart": { defaults: {} },
    }));
    check("非 block scope 与数组值被滤掉", Object.keys(mixed).length === 1 && "block:chart" in mixed);

    // 坏 json / 空值：整份放弃走默认（发布端已校验，这里是分享页兜底）。
    check("坏 json 返回空", Object.keys(parseFrozenPrefs("{oops")).length === 0);
    check("null/undefined 返回空", Object.keys(parseFrozenPrefs(null)).length === 0 && Object.keys(parseFrozenPrefs(undefined)).length === 0);
    check("对象值为 null 被滤掉", Object.keys(parseFrozenPrefs(JSON.stringify({ "block:chart": null }))).length === 0);
  });

  it("接线：schema 列 + 迁移 + 发布冻结 + 分享页注入 + store 冻结门", () => {
    const schema = readFileSync("prisma/schema.prisma", "utf8");
    const publishSrc = readFileSync("src/app/api/publish/route.ts", "utf8");
    const docPublishSrc = readFileSync("src/app/api/documents/[id]/publish/route.ts", "utf8");
    const sharePageSrc = readFileSync("src/app/p/[shareId]/page.tsx", "utf8");
    const syncSrc = readFileSync("src/components/share/FrozenPrefsSync.tsx", "utf8");
    const storeSrc = readFileSync("src/lib/preferences/store.ts", "utf8");

    check("Snapshot / DocSnapshot 各有可空 prefs 列", schema.split("prefs       String?").length === 2 || (schema.includes("prefs       String?") && schema.includes("prefs      String?")));
    check("工件发布冻结发布者块偏好", publishSrc.includes("freezeBlockPrefsJson(user.id)"));
    check("文档发布同一语义", docPublishSrc.includes("freezeBlockPrefsJson(user.id)"));
    check("分享页两条分支都挂 FrozenPrefsSync", sharePageSrc.split("<FrozenPrefsSync").length === 3);
    check("注入组件在客户端 effect 里做（SSR 模块级单例不串偏好）", syncSrc.includes("useEffect") && syncSrc.includes("\"use client\""));
    check("注入组件不信任存储：非 block scope / 非对象 / 坏 json 全滤", syncSrc.includes("startsWith(\"block:\")") && syncSrc.includes("Array.isArray"));
    check("store 冻结门：frozen 后 hydrate 不再拉 /api/prefs（登录访客偏好不覆盖冻结值）", storeSrc.includes("frozen") && storeSrc.includes("if (get().frozen || get().loaded) return"));
    check("freeze 动作置 loaded=true（块渲染器立即可读）", storeSrc.includes("frozen: true, loaded: true"));
    expect(true).toBe(true);
  });
});
