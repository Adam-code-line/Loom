"use client";

import { Check } from "lucide-react";

import { APPEARANCE_PALETTES, DEFAULT_PALETTE_ID, deriveBrandHex } from "@/lib/theme/tokens";
import { APPEARANCE_SCOPE, usePref, usePrefsStore } from "@/lib/preferences/store";

/**
 * 外观偏好面板（期③）：预设色板网格，点击即乐观写入 appearance 偏好
 * 并由 AppearanceSync 实时换装（不等网络往返，失败回滚自动还原）。
 *
 * 色板小样直接用 deriveBrandHex 的 300/600/900 三档 hex——预览与真实
 * 变量同源（tokens.ts 单源），不会出现"预览一个色、应用另一个色"。
 * 明暗三态不在这里：真相在 localStorage + DOM class（AGENTS §6.1），
 * 入口在右上角用户菜单，这里只放一行指引。
 */
export function AppearancePanel() {
  const appearance = usePref(APPEARANCE_SCOPE);
  const loaded = usePrefsStore((s) => s.loaded);
  const setPref = usePrefsStore((s) => s.setPref);

  const current =
    loaded && appearance && typeof appearance.palette === "string"
      ? appearance.palette
      : DEFAULT_PALETTE_ID;

  return (
    <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
        <PaletteGlyph />
        外观与主题
      </div>
      <p className="mt-1 text-xs text-muted-foreground/80">
        品牌色板全局生效（含图表画布的结构色）；明暗三态在右上角用户菜单切换。
      </p>
      <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
        {APPEARANCE_PALETTES.map((p) => {
          const hex = deriveBrandHex(p);
          const active = current === p.id;
          return (
            <button
              key={p.id}
              type="button"
              disabled={!loaded}
              onClick={() => void setPref(APPEARANCE_SCOPE, { palette: p.id })}
              className={`relative flex items-center gap-2.5 rounded-lg border p-2.5 text-left transition disabled:opacity-60 ${
                active
                  ? "border-brand/60 bg-brand/[0.06]"
                  : "border-foreground/12 hover:border-foreground/30"
              }`}
            >
              {/* 三档小样：亮 → 主 → 深，同源自派生色阶。 */}
              <span className="flex overflow-hidden rounded-md border border-foreground/10">
                {[300, 600, 900].map((step) => (
                  <span
                    key={step}
                    className="h-6 w-3.5"
                    style={{ backgroundColor: hex[step as 300 | 600 | 900] }}
                  />
                ))}
              </span>
              <span className="text-xs text-foreground">{p.label}</span>
              {active ? (
                <Check className="absolute right-2 top-2 size-3 text-brand" aria-hidden />
              ) : null}
            </button>
          );
        })}
      </div>
    </section>
  );
}

/** 面板小图标（借用品牌圆点构图，不引新依赖）。 */
function PaletteGlyph() {
  return (
    <span className="flex size-5 items-center justify-center rounded-full bg-brand/85">
      <span className="size-2 rounded-full bg-white/90" />
    </span>
  );
}
