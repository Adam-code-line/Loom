import { z } from "zod";

/**
 * 图片网格区块：用于展示截图 / 作品集 / 场景图。
 * 图片地址接受任意 http(s) 链接，用原生 img 绕开 next/image 的域名白名单。
 *
 * 配色走 `--loom-*` 语义变量，随工作台主题切换而换肤。
 */

export const gallerySchema = z.object({
  title: z.string().optional().describe("区块标题，留空则不显示"),
  columns: z
    .number()
    .min(1)
    .max(4)
    .default(3)
    .describe("列数，1–4"),
  items: z
    .array(
      z.object({
        url: z.string().describe("图片地址"),
        caption: z.string().optional().describe("图片说明"),
      }),
    )
    .min(1)
    .describe("图片列表"),
});

export type GalleryProps = z.infer<typeof gallerySchema>;

export function GalleryBlock({ payload }: { payload: GalleryProps }) {
  const { title, columns, items } = payload;
  const cols = Math.min(Math.max(columns ?? 3, 1), 4);

  return (
    <section
      className="w-full px-8 py-20"
      style={{ background: "var(--loom-surface)" }}
    >
      <div className="mx-auto max-w-6xl">
        {title ? (
          <h2
            className="text-center text-3xl font-semibold tracking-tight"
            style={{ color: "var(--loom-heading)" }}
          >
            {title}
          </h2>
        ) : null}

        <div
          className="mt-10 grid gap-4"
          style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
        >
          {(items ?? []).map((item, i) => (
            <figure
              key={`${item.url}-${i}`}
              className="overflow-hidden rounded-2xl border"
              style={{
                borderColor: "var(--loom-border)",
                background: "var(--loom-surface-alt)",
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={item.url}
                alt={item.caption ?? `图片 ${i + 1}`}
                className="aspect-[4/3] w-full object-cover"
              />
              {item.caption ? (
                <figcaption
                  className="px-4 py-3 text-sm"
                  style={{ color: "var(--loom-body)" }}
                >
                  {item.caption}
                </figcaption>
              ) : null}
            </figure>
          ))}
        </div>
      </div>
    </section>
  );
}
