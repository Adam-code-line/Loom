import { z } from "zod";

/**
 * 行动号召区块：页面收尾处的转化按钮。
 * 与 hero 的区别是"强调动作"，因此背景用深色，按钮用浅色反白。
 *
 * 深色区走 --loom-strong*，按钮走 --loom-surface（在深色主题下会自动变成浅色按钮，
 * 仍然保持"与背景强对比"这一设计意图）。
 */

export const ctaSchema = z.object({
  title: z.string().describe("号召标题"),
  subtitle: z.string().optional().describe("补充说明"),
  buttonLabel: z.string().describe("按钮文案"),
  buttonHref: z.string().optional().describe("按钮跳转地址"),
});

export type CtaProps = z.infer<typeof ctaSchema>;

export function CtaBlock({ payload }: { payload: CtaProps }) {
  const { title, subtitle, buttonLabel, buttonHref } = payload;

  return (
    <section
      className="w-full px-8 py-20"
      style={{ background: "var(--loom-strong)" }}
    >
      <div className="mx-auto max-w-2xl text-center">
        <h2
          className="text-3xl font-semibold tracking-tight"
          style={{ color: "var(--loom-strong-fg)" }}
        >
          {title}
        </h2>
        {subtitle ? (
          <p
            className="mt-4 text-base leading-relaxed"
            style={{ color: "var(--loom-strong-body)" }}
          >
            {subtitle}
          </p>
        ) : null}
        <span
          className="mt-8 inline-flex cursor-pointer items-center rounded-xl px-6 py-3 text-sm font-medium transition hover:opacity-90"
          style={{
            background: "var(--loom-surface)",
            color: "var(--loom-heading)",
          }}
        >
          {buttonLabel}
          {buttonHref ? <span className="sr-only">：{buttonHref}</span> : null}
        </span>
      </div>
    </section>
  );
}
