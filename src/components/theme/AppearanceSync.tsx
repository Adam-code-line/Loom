"use client";

import { useEffect } from "react";

import { APPEARANCE_CHANGE_EVENT, appearanceCss } from "@/lib/theme/tokens";
import { usePref, usePrefsStore } from "@/lib/preferences/store";

/**
 * 色板的客户端实时换装（块个性化定制方案 §12.3）。
 *
 * 分工：**SSR 首绘**由 root layout 直读偏好注入内联 <style>（无闪变）；
 * 这里只负责"设置面板里点色板 → 立即换装"的实时性——偏好 store 乐观更新
 * 后，本组件把最新 appearanceCss 写进同一个 style 标签。
 *
 * 纪律：appearance scope 还没 hydrate 到时**不碰** style 标签（SSR 注入的
 * 那份是同一来源，覆盖它会闪回默认）；hydrate 到但偏好是默认色板/未知值
 * 时清空覆写，回落到 Tailwind 默认表。
 */
export function AppearanceSync() {
  const appearance = usePref("appearance");
  const loaded = usePrefsStore((s) => s.loaded);

  useEffect(() => {
    if (!loaded) return;
    const palette =
      appearance && typeof appearance.palette === "string" ? appearance.palette : undefined;
    const css = palette ? appearanceCss(palette) : null;
    const el =
      (document.getElementById("loom-appearance") as HTMLStyleElement | null) ??
      (() => {
        const tag = document.createElement("style");
        tag.id = "loom-appearance";
        document.head.appendChild(tag);
        return tag;
      })();
    const next = css ?? "";
    if (el.textContent !== next) {
      el.textContent = next;
      // Canvas 组件（首页织机 / 知识织锦）吃不到 CSS 变量，通知它们重读重绘。
      window.dispatchEvent(new Event(APPEARANCE_CHANGE_EVENT));
    }
  }, [appearance, loaded]);

  return null;
}
