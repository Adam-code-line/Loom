import { z } from "zod";

/**
 * 常见问题区块。
 *
 * 用原生 <details>/<summary> 实现折叠：无需 JS、无需 React 事件，
 * 因此在 iframe 预览里也能正常展开收起——这是刻意选择的实现方式。
 *
 * 分隔线不用 divide-y（它只能继承全局 border-color，无法跟随主题），
 * 而是给上下边显式指定 --loom-border，保证换主题时分隔线一起变。
 */

export const faqSchema = z.object({
  title: z.string().optional().describe("区块标题"),
  items: z
    .array(
      z.object({
        question: z.string().describe("问题"),
        answer: z.string().describe("回答"),
      }),
    )
    .min(1)
    .describe("问答列表"),
});

export type FaqProps = z.infer<typeof faqSchema>;

export function FaqBlock({ payload }: { payload: FaqProps }) {
  const { title, items } = payload;

  return (
    <section
      className="w-full px-8 py-20"
      style={{ background: "var(--loom-surface)" }}
    >
      <div className="mx-auto max-w-3xl">
        {title ? (
          <h2
            className="text-center text-3xl font-semibold tracking-tight"
            style={{ color: "var(--loom-heading)" }}
          >
            {title}
          </h2>
        ) : null}

        <div
          className="mt-10"
          style={{ borderTop: "1px solid var(--loom-border)" }}
        >
          {(items ?? []).map((item, i) => (
            <details
              key={`${item.question}-${i}`}
              className="group py-4"
              style={{ borderBottom: "1px solid var(--loom-border)" }}
            >
              <summary
                className="flex cursor-pointer list-none items-center justify-between gap-4 text-left text-base font-medium"
                style={{ color: "var(--loom-heading)" }}
              >
                {item.question}
                <span
                  className="shrink-0 transition group-open:rotate-45"
                  style={{ color: "var(--loom-muted)" }}
                >
                  +
                </span>
              </summary>
              <p
                className="mt-3 text-sm leading-relaxed"
                style={{ color: "var(--loom-body)" }}
              >
                {item.answer}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}
