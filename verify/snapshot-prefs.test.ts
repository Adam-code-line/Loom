/**
 * 快照冻结偏好（块个性化定制方案 §6，期⑤第一笔）回归。
 *
 * 纪律：DB 依赖层（freezeBlockPrefsJson）靠发布路由的接线断言锁住，
 * 行为断言覆盖纯函数（parseFrozenPrefs 的"不信任存储内容"降级）与
 * store 冻结门的真实行为（zustand 在 node 里可跑，fetch 用桩）。
 */
import { readFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { parseFrozenPrefs } from "../src/lib/preferences/server";
import { usePrefsStore } from "../src/lib/preferences/store";
import { check } from "./_harness";

/* ── parseFrozenPrefs 行为：收 block: scope 与 appearance 的对象值 ───── */
const good = parseFrozenPrefs(
  JSON.stringify({
    "block:chart": { defaults: { chartType: "bar" }, enabled: true },
    "block:scene3d": { palette: ["brand-600"] },
  }),
);
check("block scope 对象值全保留", Object.keys(good).length === 2);
check("偏好体原样透传", (good["block:chart"] as { defaults?: unknown }).defaults !== undefined);

const mixed = parseFrozenPrefs(
  JSON.stringify({
    appearance: { palette: "ember" },
    "block:canvas": [1, 2, 3],
    "block:chart": { defaults: {} },
  }),
);
check(
  "appearance 保留（分享页要呈现发布时的色板，2026-11-18 修复）、数组值仍滤掉",
  Object.keys(mixed).length === 2 && "appearance" in mixed && "block:chart" in mixed && !("block:canvas" in mixed),
);
check(
  "appearance 值体透传（AppearanceSync 靠它取 palette）",
  (mixed.appearance as { palette?: string }).palette === "ember",
);

check("坏 json 返回空", Object.keys(parseFrozenPrefs("{oops")).length === 0);
check("null/undefined 返回空", Object.keys(parseFrozenPrefs(null)).length === 0 && Object.keys(parseFrozenPrefs(undefined)).length === 0);
check("对象值为 null 被滤掉", Object.keys(parseFrozenPrefs(JSON.stringify({ "block:chart": null }))).length === 0);

/* ── store 冻结门行为：freeze 拦 hydrate、unfreeze 恢复 ─────────────── */
// 模块级单例，每条用例先 unfreeze 归零（它就是为此设计的重置动作）。
describe("偏好 store 冻结门（2026-11-18 修复回归）", () => {
  beforeEach(() => {
    usePrefsStore.getState().unfreeze();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    usePrefsStore.getState().unfreeze();
  });

  it("freeze 后 hydrate 不发请求（登录访客偏好不覆盖冻结值）", async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response("{}"));
    vi.stubGlobal("fetch", fetchMock);
    usePrefsStore.getState().freeze({ "block:chart": { palette: ["brand-600"] } });
    await usePrefsStore.getState().hydrate();
    expect(fetchMock).not.toHaveBeenCalled();
    // 冻结值可读、loaded 已置位（块渲染器立即消费）。
    expect(usePrefsStore.getState().frozen).toBe(true);
    expect(usePrefsStore.getState().loaded).toBe(true);
    expect(usePrefsStore.getState().prefs["block:chart"]).toBeDefined();
  });

  it("unfreeze 后 hydrate 恢复并写入自己的偏好（离开分享页回到文档页的通路）", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ prefs: { appearance: { palette: "ember" } } })),
    );
    vi.stubGlobal("fetch", fetchMock);
    usePrefsStore.getState().freeze({ "block:chart": { palette: ["x"] } });
    usePrefsStore.getState().unfreeze();
    expect(usePrefsStore.getState().frozen).toBe(false);
    expect(usePrefsStore.getState().loaded).toBe(false);
    expect(Object.keys(usePrefsStore.getState().prefs)).toHaveLength(0);

    await usePrefsStore.getState().hydrate();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(usePrefsStore.getState().loaded).toBe(true);
    expect((usePrefsStore.getState().prefs.appearance as { palette?: string }).palette).toBe("ember");
    // 作者冻结的块偏好不再残留（自己的页面不能带着别人的偏好渲染）。
    expect(usePrefsStore.getState().prefs["block:chart"]).toBeUndefined();
  });

  it("hydrate 失败置 loaded（防消费点重试打爆接口）", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network")));
    await usePrefsStore.getState().hydrate();
    expect(usePrefsStore.getState().loaded).toBe(true);
  });
});

/* ── 接线：schema 列 + 发布冻结 + 分享页注入 + store 冻结门 ────────── */
const schema = readFileSync("prisma/schema.prisma", "utf8");
const publishSrc = readFileSync("src/app/api/publish/route.ts", "utf8");
const docPublishSrc = readFileSync("src/app/api/documents/[id]/publish/route.ts", "utf8");
const sharePageSrc = readFileSync("src/app/p/[shareId]/page.tsx", "utf8");
const syncSrc = readFileSync("src/components/share/FrozenPrefsSync.tsx", "utf8");
const storeSrc = readFileSync("src/lib/preferences/store.ts", "utf8");
const serverPrefSrc = readFileSync("src/lib/preferences/server.ts", "utf8");

check("Snapshot / DocSnapshot 各有可空 prefs 列", schema.includes("prefs       String?") && schema.includes("prefs      String?"));
check("工件发布冻结发布者偏好", publishSrc.includes("freezeBlockPrefsJson(user.id)"));
check("文档发布同一语义", docPublishSrc.includes("freezeBlockPrefsJson(user.id)"));
check("冻结范围收编 appearance（发布端 OR appearance）", serverPrefSrc.includes('{ scope: "appearance" }'));
check("分享页两条分支都挂 FrozenPrefsSync", sharePageSrc.split("<FrozenPrefsSync").length === 3);
check("注入组件在客户端 effect 里做（SSR 模块级单例不串偏好）", syncSrc.includes("useEffect") && syncSrc.includes('"use client"'));
check("注入组件不信任存储：范围外 scope / 非对象 / 坏 json 全滤", syncSrc.includes('startsWith("block:")') && syncSrc.includes('scope === "appearance"') && syncSrc.includes("Array.isArray"));
check("卸载必须 unfreeze（模块级单例不解冻 = 自己的页面被永久冻结）", syncSrc.includes("return () => usePrefsStore.getState().unfreeze()"));
check("store 冻结门：frozen 后 hydrate 不再拉 /api/prefs（登录访客偏好不覆盖冻结值）", storeSrc.includes("frozen") && storeSrc.includes("if (get().frozen || get().loaded) return"));
check("freeze 动作置 loaded=true（块渲染器立即可读）", storeSrc.includes("frozen: true, loaded: true"));
check("unfreeze 重置为未加载（hydrate 通路恢复）", storeSrc.includes("unfreeze: () => set({ prefs: {}, frozen: false, loaded: false })"));
check("hydrate 钩子订阅 frozen/loaded（解冻后能重新触发，不只靠 enabled）", storeSrc.includes("const frozen = usePrefsStore((s) => s.frozen)") && storeSrc.includes("[enabled, frozen, loaded]"));
