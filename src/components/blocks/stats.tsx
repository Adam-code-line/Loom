import { z } from "zod";

/**
 * 数据指标区块：一排大数字，用于"信任背书"。
 * 纯展示，无交互，适合放在 hero 与 features 之间。
 *
 * 配色走 `--loom-*` 语义变量，随工作台主题切换而换肤。
 */

export const statsSchema = z.object({
  title: z.string().optional().describe("区块标题，留空则不显示"),
  items: z
    .array(
      z.object({
        value: z.string().describe("数值，例如 10x / 99.9% / 12,000+"),
        label: z.string().describe("指标名"),
      }),
    )
    .min(1)
    .describe("指标列表"),
});

export type StatsProps = z.infer<typeof statsSchema>;

export function StatsBlock({ payload }: { payload: StatsProps }) {
  const { title, items } = payload;

  return (
    <section
      className="w-full px-8 py-16"
      style={{ background: "var(--loom-surface)" }}
    >
      <div className="mx-auto max-w-6xl">
        {title ? (
          <h2
            className="text-center text-sm font-medium uppercase tracking-[0.18em]"
            style={{ color: "var(--loom-muted)" }}
          >
            {title}
          </h2>
        ) : null}

        <dl
          className="mt-8 grid gap-8 border-y py-10"
          style={{
            borderColor: "var(--loom-border)",
            gridTemplateColumns: `repeat(${Math.min(items.length, 4)}, minmax(0, 1fr))`,
          }}
        >
          {(items ?? []).map((item, i) => (
            <div key={`${item.label}-${i}`} className="text-center">
              <dt
                className="text-4xl font-semibold tracking-tight"
                style={{ color: "var(--loom-heading)" }}
              >
                {item.value}
              </dt>
              <dd className="mt-2 text-sm" style={{ color: "var(--loom-body)" }}>
                {item.label}
              </dd>
            </div>
          ))}
        </dl>
      </div>
    </section>
  );
}
