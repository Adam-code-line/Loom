"use client";

import { useEffect } from "react";

import { usePrefsStore } from "@/lib/preferences/store";

/**
 * 分享页的冻结偏好注入（块个性化方案 §6，期⑤）。
 *
 * 发布快照时把作者的偏好冻进了 `prefs` 列（/api/publish 与文档发布路由，
 * 含 `block:*` 与 `appearance` 两个来源），这里在客户端挂载后注入偏好
 * store——访客看到的块配色与容器色板 = 作者发布那一刻的样子，而不是
 * 渲染器出厂默认，也不被访客自己的偏好覆盖（store 的 frozen 门会拦掉
 * 后续的 /api/prefs hydrate）。
 *
 * appearance 也在冻结范围里（2026-11-18 修复"分享页主题不是发布时的"）：
 * 外观换装由 AppearanceSync 消费 store 的 appearance scope——注入后分享页
 * 自动呈现作者的色板（登录访客 root layout 注入的自己的色板会被同一
 * 标签的接管覆盖）。
 *
 * 为什么只在 effect 里做：偏好 store 是模块级单例，SSR 渲染期间 setState
 * 会跨请求串偏好（用户 A 的快照漏进用户 B 的响应）——与"服务端数据不进
 * zustand 源头位"的规矩①同一道理。代价是 SSR 首帧块先用内置默认、注入
 * 后换装，与登录用户的偏好 hydrate 时序一致，可接受。
 *
 * **卸载必须 unfreeze**（2026-11-18 修复"文档页被冻结"）：store 是模块级
 * 单例、App Router 内导航不重载模块——只冻结不解冻，用户从分享页回到
 * 自己的页面后 hydrate 被永久拦死、AppearanceSync 还会把 SSR 注入的
 * 色板标签清空。清理先于新页面 effect 运行，unfreeze 后一切恢复常规。
 *
 * 解析侧不信任存储内容：非 block:/appearance scope / 非对象值 / 坏 json
 * 全滤掉走默认。
 */
export function FrozenPrefsSync({ prefsJson }: { prefsJson: string | null }) {
  useEffect(() => {
    if (!prefsJson) return;
    try {
      const raw = JSON.parse(prefsJson) as Record<string, unknown>;
      const prefs: Record<string, Record<string, unknown>> = {};
      for (const [scope, value] of Object.entries(raw)) {
        const allowed = scope === "appearance" || scope.startsWith("block:");
        if (allowed && value && typeof value === "object" && !Array.isArray(value)) {
          prefs[scope] = value as Record<string, unknown>;
        }
      }
      if (Object.keys(prefs).length > 0) {
        usePrefsStore.getState().freeze(prefs);
      }
    } catch {
      // 坏 json：整份放弃，访客走内置默认（发布端已校验过，这里是兜底）。
    }
    // 离开分享页（App Router 内导航）必须解冻：见上方"卸载必须 unfreeze"。
    return () => usePrefsStore.getState().unfreeze();
  }, [prefsJson]);
  return null;
}
