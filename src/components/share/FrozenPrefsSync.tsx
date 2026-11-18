"use client";

import { useEffect } from "react";

import { usePrefsStore } from "@/lib/preferences/store";

/**
 * 分享页的冻结偏好注入（块个性化方案 §6，期⑤）。
 *
 * 发布快照时把作者的块偏好冻进了 `prefs` 列（/api/publish 与文档发布路由），
 * 这里在客户端挂载后注入偏好 store——访客看到的块配色 = 作者的偏好，
 * 而不是渲染器出厂默认，也不被访客自己的偏好覆盖（store 的 frozen 门
 * 会拦掉后续的 /api/prefs hydrate）。
 *
 * 为什么只在 effect 里做：偏好 store 是模块级单例，SSR 渲染期间 setState
 * 会跨请求串偏好（用户 A 的快照漏进用户 B 的响应）——与"服务端数据不进
 * zustand 源头位"的规矩①同一道理。代价是 SSR 首帧块先用内置默认、hydrate
 * 后换装，与登录用户的偏好 hydrate 时序一致，可接受。
 *
 * 解析侧不信任存储内容：非 block: scope / 非对象值 / 坏 json 全滤掉走默认。
 */
export function FrozenPrefsSync({ prefsJson }: { prefsJson: string | null }) {
  useEffect(() => {
    if (!prefsJson) return;
    try {
      const raw = JSON.parse(prefsJson) as Record<string, unknown>;
      const prefs: Record<string, Record<string, unknown>> = {};
      for (const [scope, value] of Object.entries(raw)) {
        if (scope.startsWith("block:") && value && typeof value === "object" && !Array.isArray(value)) {
          prefs[scope] = value as Record<string, unknown>;
        }
      }
      if (Object.keys(prefs).length > 0) {
        usePrefsStore.getState().freeze(prefs);
      }
    } catch {
      // 坏 json：整份放弃，访客走内置默认（发布端已校验过，这里是兜底）。
    }
  }, [prefsJson]);
  return null;
}
