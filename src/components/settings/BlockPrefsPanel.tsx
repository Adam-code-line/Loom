"use client";

import { useState } from "react";
import { Check } from "lucide-react";

import { PALETTE_TOKEN_HEX } from "@/lib/theme/tokens";
import { parseBlockKindPref } from "@/lib/preferences/block-defaults";
import { blockPrefScope, usePref, usePrefsStore } from "@/lib/preferences/store";


/**
 * 块偏好管理面板（块个性化方案 §5.2 的 P1 最小形态）。
 *
 * 分工边界：defaults（chart 的取参默认）在**就地编辑面板**的「设为默认」
 * 按钮里管理（§5.1——定制发生在块身边）；这里管的是按钮够不到的两条通路：
 *   - **palette**（视觉通路）：从 token 词汇表点选，顺序即系列取色顺序；
 *   - **structural**（结构通路）：自然语言，只进提示词（§4.2 唯一通路）；
 * 外加按类型开关与清除。
 *
 * 色板小样直接渲染 PALETTE_TOKEN_HEX 的 hex——与渲染端解析同一张表，
 * 预览不会骗人（AppearancePanel 同款纪律）。词汇表与 scene3d 的具名调色板
 * 同名，所以这里选的名字就是提示词里教模型用的名字。
 */

const KINDS: Array<{ kind: string; label: string; hint: string; structural: boolean }> = [
  {
    kind: "chart",
    label: "图表",
    hint: "色板按序替换系列色（系列多于色板时循环取用）；取参默认（图型/轴键）在块的编辑面板里设",
    structural: false,
  },
  {
    kind: "canvas",
    label: "画布",
    hint: "色板前四色依次接管 节点填充 / 描边 / 连线 / 箭头 的默认色（模型显式给色的图元不受影响）",
    structural: true,
  },
  {
    kind: "scene3d",
    label: "3D 场景",
    hint: "色板按序替换未指定颜色对象的系列色；所选具名色会一并写进生成提示词",
    structural: true,
  },
];

const SWATCHES = Object.keys(PALETTE_TOKEN_HEX);

export function BlockPrefsPanel() {
  const loaded = usePrefsStore((s) => s.loaded);
  const setPref = usePrefsStore((s) => s.setPref);
  const clearPref = usePrefsStore((s) => s.clearPref);

  return (
    <section className="rounded-xl border border-foreground/[0.08] bg-card/60 p-4">
      <div className="flex items-center gap-3 text-[11px] text-muted-foreground">
        <Glyph />
        块偏好
      </div>
      <p className="mt-1 text-xs text-muted-foreground/80">
        色板与结构偏好全局生效；单个块的手动样式永远优先（偏好缺了才补，不覆盖）。
      </p>
      <div className="mt-3 space-y-3">
        {KINDS.map((k) => (
          <KindRow key={k.kind} def={k} loaded={loaded} setPref={setPref} clearPref={clearPref} />
        ))}
      </div>
    </section>
  );
}

function KindRow({
  def,
  loaded,
  setPref,
  clearPref,
}: {
  def: { kind: string; label: string; hint: string; structural: boolean };
  loaded: boolean;
  setPref: (scope: string, value: Record<string, unknown>) => Promise<void>;
  clearPref: (scope: string) => Promise<void>;
}) {
  const scope = blockPrefScope(def.kind);
  const pref = parseBlockKindPref(usePref(scope));
  /** null = 没在编辑（textarea 显示已存值）；字符串 = 编辑中的草稿。 */
  const [structuralDraft, setStructuralDraft] = useState<string | null>(null);
  const enabled = pref?.enabled !== false;
  const palette: string[] = pref?.palette ?? [];

  /** 点色块切换：已选中的移除，未选中的追加到队尾（顺序 = 系列取色序）。 */
  function toggleToken(id: string) {
    const next = palette.includes(id)
      ? palette.filter((x) => x !== id)
      : [...palette, id].slice(0, 8);
    void setPref(scope, { ...(pref ?? {}), palette: next, enabled: true });
  }

  async function saveStructural() {
    if (structuralDraft === null) return;
    const text = structuralDraft.trim();
    const rest = { ...(pref ?? {}) };
    delete rest.structural;
    await setPref(scope, { ...rest, ...(text ? { structural: text.slice(0, 200) } : {}) });
    setStructuralDraft(null);
  }

  return (
    <div className="rounded-lg border border-foreground/10 p-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium text-foreground">{def.label}</span>
        <div className="flex items-center gap-2">
          {pref ? (
            <button
              type="button"
              disabled={!loaded}
              onClick={() => void clearPref(scope)}
              className="cursor-pointer text-[10px] text-muted-foreground transition hover:text-destructive"
            >
              清除
            </button>
          ) : null}
          <button
            type="button"
            disabled={!loaded}
            onClick={() => void setPref(scope, { ...(pref ?? {}), enabled: !enabled })}
            className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-[10px] transition ${
              enabled
                ? "border-brand/40 bg-brand/[0.08] text-brand"
                : "border-foreground/15 text-muted-foreground"
            }`}
          >
            <Check className="size-2.5" aria-hidden />
            {enabled ? "遵守中" : "已停用"}
          </button>
        </div>
      </div>

      <p className="mt-1 text-[10px] leading-relaxed text-muted-foreground/80">{def.hint}</p>

      {/* 色板词汇表：点选组成用户的系列色板（有序，角标显示取色顺序）。 */}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">
        {SWATCHES.map((id) => {
          const idx = palette.indexOf(id);
          return (
            <button
              key={id}
              type="button"
              disabled={!loaded}
              title={idx >= 0 ? `${id} · 第 ${idx + 1} 位（点击移除）` : id}
              onClick={() => toggleToken(id)}
              className="relative size-5 rounded border transition hover:scale-110"
              style={{
                backgroundColor: PALETTE_TOKEN_HEX[id],
                borderColor: idx >= 0 ? "hsl(var(--brand))" : "hsl(var(--border))",
                boxShadow: idx >= 0 ? "0 0 0 1.5px hsl(var(--brand) / 0.5)" : undefined,
              }}
            >
              {idx >= 0 ? (
                <span className="absolute -right-1.5 -top-2 rounded bg-brand px-1 text-[9px] font-medium leading-tight text-white">
                  {idx + 1}
                </span>
              ) : null}
            </button>
          );
        })}
        {palette.length > 0 ? (
          <span className="ml-1 text-[10px] text-muted-foreground">已选 {palette.length} 色</span>
        ) : null}
      </div>

      {def.structural ? (
        <div className="mt-2">
          <textarea
            value={structuralDraft ?? pref?.structural ?? ""}
            onChange={(e) => setStructuralDraft(e.target.value)}
            disabled={!loaded}
            rows={2}
            maxLength={200}
            placeholder="结构偏好（可选，只影响 AI 生成，如：节点用圆角矩形、流程横向布局）"
            className="w-full resize-none rounded-md border border-foreground/12 bg-background/60 px-2 py-1.5 text-[11px] text-foreground outline-none transition placeholder:text-muted-foreground focus:border-primary/60"
          />
          {structuralDraft !== null ? (
            <div className="mt-1 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setStructuralDraft(null)}
                className="cursor-pointer text-[10px] text-muted-foreground hover:text-foreground"
              >
                放弃
              </button>
              <button
                type="button"
                onClick={() => void saveStructural()}
                className="cursor-pointer text-[10px] font-medium text-brand hover:underline"
              >
                保存
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** 面板小图标（品牌圆点构图，与外观面板一致）。 */
function Glyph() {
  return (
    <span className="flex size-5 items-center justify-center rounded-full bg-brand/85">
      <span className="size-2 rounded-full bg-white/90" />
    </span>
  );
}
