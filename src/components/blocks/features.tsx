import type { LucideIcon } from "lucide-react";
import {
  Blocks,
  Compass,
  Layers,
  Palette,
  Share2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Zap,
} from "lucide-react";
import { z } from "zod";

/**
 * 特性网格区块：3 列卡片，每张一个图标 + 标题 + 说明。
 *
 * 图标走白名单映射而不是动态 import：
 * 检视器里给一个下拉，既能保证图标一定存在，又不把 lucide 全量打进产物。
 *
 * 配色走 `--loom-*` 语义变量，随工作台主题切换而换肤。
 */

const ICON_MAP: Record<string, LucideIcon> = {
  Layers,
  Blocks,
  SlidersHorizontal,
  Share2,
  Sparkles,
  Zap,
  ShieldCheck,
  Palette,
  Compass,
};

export const FEATURE_ICON_NAMES = Object.keys(ICON_MAP);

export const featuresSchema = z.object({
  title: z.string().optional().describe("区块标题，留空则只显示卡片"),
  subtitle: z.string().optional().describe("区块副标题"),
  items: z
    .array(
      z.object({
        icon: z
          .enum(FEATURE_ICON_NAMES as [string, ...string[]])
          .default("Sparkles")
          .describe("图标名"),
        title: z.string().describe("特性名"),
        desc: z.string().describe("一句话说明"),
      }),
    )
    .min(1)
    .describe("特性卡片列表"),
});

export type FeaturesProps = z.infer<typeof featuresSchema>;

export function FeaturesBlock({ payload }: { payload: FeaturesProps }) {
  const { title, subtitle, items } = payload;

  return (
    <section
      className="w-full px-8 py-20"
      style={{ background: "var(--loom-surface-alt)" }}
    >
      <div className="mx-auto max-w-6xl">
        {title || subtitle ? (
          <div className="mx-auto max-w-2xl text-center">
            {title ? (
              <h2
                className="text-3xl font-semibold tracking-tight"
                style={{ color: "var(--loom-heading)" }}
              >
                {title}
              </h2>
            ) : null}
            {subtitle ? (
              <p className="mt-3 text-base" style={{ color: "var(--loom-body)" }}>
                {subtitle}
              </p>
            ) : null}
          </div>
        ) : null}

        <div className="mt-12 grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
          {(items ?? []).map((item, i) => {
            const Icon = ICON_MAP[item.icon] ?? Sparkles;
            return (
              <div
                key={`${item.title}-${i}`}
                className="rounded-2xl border p-6 shadow-sm"
                style={{
                  borderColor: "var(--loom-border)",
                  background: "var(--loom-surface)",
                }}
              >
                <span
                  className="inline-flex size-10 items-center justify-center rounded-xl border"
                  style={{
                    borderColor: "var(--loom-border)",
                    color: "var(--loom-heading)",
                  }}
                >
                  <Icon className="size-5" />
                </span>
                <h3
                  className="mt-4 text-base font-semibold"
                  style={{ color: "var(--loom-heading)" }}
                >
                  {item.title}
                </h3>
                <p
                  className="mt-2 text-sm leading-relaxed"
                  style={{ color: "var(--loom-body)" }}
                >
                  {item.desc}
                </p>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
