import { z } from "zod";

/**
 * 页脚区块：品牌 + 若干链接分组 + 版权行。
 * 链接用数组套数组，正好用来验证检视器的"嵌套数组"表单能力。
 *
 * 配色走 `--loom-*` 语义变量，随工作台主题切换而换肤。
 */

export const footerSchema = z.object({
  brand: z.string().describe("品牌名"),
  tagline: z.string().optional().describe("一句话标语"),
  columns: z
    .array(
      z.object({
        title: z.string().describe("分组标题"),
        links: z
          .array(
            z.object({
              label: z.string().describe("链接文案"),
              href: z.string().describe("链接地址"),
            }),
          )
          .describe("该分组下的链接"),
      }),
    )
    .describe("链接分组"),
  copyright: z.string().optional().describe("版权行文案"),
});

export type FooterProps = z.infer<typeof footerSchema>;

export function FooterBlock({ payload }: { payload: FooterProps }) {
  const { brand, tagline, columns, copyright } = payload;

  return (
    <footer
      className="w-full border-t px-8 py-14"
      style={{
        borderColor: "var(--loom-border)",
        background: "var(--loom-surface-alt)",
      }}
    >
      <div className="mx-auto max-w-6xl">
        <div className="flex flex-col gap-10 md:flex-row md:justify-between">
          <div className="max-w-xs">
            <div className="flex items-center gap-2">
              <span
                className="inline-flex size-7 items-center justify-center rounded-lg text-xs font-bold"
                style={{
                  background: "var(--loom-btn)",
                  color: "var(--loom-btn-fg)",
                }}
              >
                {(brand || "L").slice(0, 1).toUpperCase()}
              </span>
              <span
                className="text-base font-semibold"
                style={{ color: "var(--loom-heading)" }}
              >
                {brand}
              </span>
            </div>
            {tagline ? (
              <p
                className="mt-3 text-sm leading-relaxed"
                style={{ color: "var(--loom-body)" }}
              >
                {tagline}
              </p>
            ) : null}
          </div>

          <div className="grid gap-8 sm:grid-cols-2 md:grid-cols-3">
            {(columns ?? []).map((col, i) => (
              <div key={`${col.title}-${i}`}>
                <h3
                  className="text-xs font-semibold uppercase tracking-[0.14em]"
                  style={{ color: "var(--loom-muted)" }}
                >
                  {col.title}
                </h3>
                <ul className="mt-3 space-y-2">
                  {(col.links ?? []).map((link, j) => (
                    <li key={`${link.label}-${j}`}>
                      <span
                        className="cursor-pointer text-sm transition hover:underline"
                        style={{ color: "var(--loom-body)" }}
                      >
                        {link.label}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>

        {copyright ? (
          <div
            className="mt-12 border-t pt-6 text-xs"
            style={{
              borderColor: "var(--loom-border)",
              color: "var(--loom-muted)",
            }}
          >
            {copyright}
          </div>
        ) : null}
      </div>
    </footer>
  );
}
