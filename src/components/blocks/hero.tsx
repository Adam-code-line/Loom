import { z } from "zod";

/**
 * Hero 头部区块：落地页的第一屏。
 *
 * 字段刻意做得很小：一个标题 + 可选副标题 + 两个可选按钮 + 对齐方式。
 * 小字段集是刻意为之——检视器里几秒就能改完，而不是面对十几个参数。
 *
 * 配色不写死：颜色统一走 `--loom-*` 语义变量（见 `PREVIEW_TOKEN_DEFAULTS`），
 * 区块在对话流与文档页里渲染时由父文档的 `:root` 默认值兜底。
 * 只在无法用 class 表达的地方用内联样式——CSS 变量在内联样式里的优先级最高，
 * 不会被 Tailwind 的 preflight / 父文档样式覆盖。
 */

export const heroSchema = z.object({
  eyebrow: z
    .string()
    .optional()
    .describe("标题上方的小标签，留空则不显示"),
  title: z.string().describe("主标题，建议 8–20 字"),
  subtitle: z.string().optional().describe("副标题，一到两句话"),
  primaryCta: z.string().optional().describe("主按钮文案，留空则不显示"),
  secondaryCta: z.string().optional().describe("次按钮文案，留空则不显示"),
  align: z.enum(["center", "left"]).default("center").describe("内容对齐方式"),
});

export type HeroProps = z.infer<typeof heroSchema>;

export function HeroBlock({ payload }: { payload: HeroProps }) {
  const { eyebrow, title, subtitle, primaryCta, secondaryCta, align } = payload;
  const centered = align !== "left";

  return (
    <section
      className="w-full px-8 py-24"
      style={{ background: "var(--loom-surface)" }}
    >
      <div className={centered ? "mx-auto max-w-3xl text-center" : "max-w-3xl"}>
        {eyebrow ? (
          <span
            className="inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium"
            style={{
              borderColor: "var(--loom-border)",
              background: "var(--loom-surface-alt)",
              color: "var(--loom-body)",
            }}
          >
            <span
              className="size-1.5 rounded-full"
              style={{ background: "var(--loom-heading)" }}
            />
            {eyebrow}
          </span>
        ) : null}

        <h1
          className="mt-6 text-5xl font-semibold leading-[1.1] tracking-tight"
          style={{ color: "var(--loom-heading)" }}
        >
          {title || "未填写标题"}
        </h1>

        {subtitle ? (
          <p
            className="mt-5 text-lg leading-relaxed"
            style={{ color: "var(--loom-body)" }}
          >
            {subtitle}
          </p>
        ) : null}

        {primaryCta || secondaryCta ? (
          <div
            className={`mt-9 flex flex-wrap gap-3 ${centered ? "justify-center" : ""}`}
          >
            {primaryCta ? (
              <span
                className="inline-flex cursor-pointer items-center rounded-xl px-5 py-3 text-sm font-medium transition hover:opacity-90"
                style={{
                  background: "var(--loom-btn)",
                  color: "var(--loom-btn-fg)",
                }}
              >
                {primaryCta}
              </span>
            ) : null}
            {secondaryCta ? (
              <span
                className="inline-flex cursor-pointer items-center rounded-xl border px-5 py-3 text-sm font-medium transition hover:opacity-80"
                style={{
                  borderColor: "var(--loom-border)",
                  background: "var(--loom-surface)",
                  color: "var(--loom-heading)",
                }}
              >
                {secondaryCta}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
    </section>
  );
}
