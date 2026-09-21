import { Quote } from "lucide-react";
import { z } from "zod";

/**
 * 用户评价区块：一条大引用 + 署名。
 * 只做"一条"，而不是轮播——轮播需要交互，预览里无法可靠工作。
 *
 * 这一块是页面里的"深色反转区"，用 --loom-strong* 系列变量表达，
 * 在深色主题下会自动与整页一起反转。
 */

export const testimonialSchema = z.object({
  quote: z.string().describe("引用内容，建议 40–120 字"),
  author: z.string().describe("署名"),
  role: z.string().optional().describe("头衔 / 公司"),
  avatarUrl: z
    .string()
    .optional()
    .describe("头像图片地址，留空则用首字母圆形占位"),
});

export type TestimonialProps = z.infer<typeof testimonialSchema>;

export function TestimonialBlock({ payload }: { payload: TestimonialProps }) {
  const { quote, author, role, avatarUrl } = payload;

  return (
    <section
      className="w-full px-8 py-20"
      style={{ background: "var(--loom-strong)" }}
    >
      <figure className="mx-auto max-w-3xl text-center">
        <Quote
          className="mx-auto size-8"
          style={{ color: "var(--loom-strong-alt)" }}
        />
        <blockquote
          className="mt-6 text-2xl font-medium leading-relaxed"
          style={{ color: "var(--loom-strong-fg)" }}
        >
          “{quote}”
        </blockquote>
        <figcaption className="mt-8 flex items-center justify-center gap-3">
          {avatarUrl ? (
            // 头像来自用户填写的任意地址，这里用原生 img 避免 next/image 的域名白名单限制
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={avatarUrl}
              alt={author}
              className="size-10 rounded-full object-cover"
            />
          ) : (
            <span
              className="inline-flex size-10 items-center justify-center rounded-full text-sm font-semibold"
              style={{
                background: "var(--loom-strong-alt)",
                color: "var(--loom-strong-fg)",
              }}
            >
              {(author || "?").slice(0, 1)}
            </span>
          )}
          <div className="text-left">
            <div
              className="text-sm font-medium"
              style={{ color: "var(--loom-strong-fg)" }}
            >
              {author}
            </div>
            {role ? (
              <div
                className="text-xs"
                style={{ color: "var(--loom-strong-body)" }}
              >
                {role}
              </div>
            ) : null}
          </div>
        </figcaption>
      </figure>
    </section>
  );
}
