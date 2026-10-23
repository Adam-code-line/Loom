import { z } from "zod";

import { Markdown } from "@/lib/chat/markdown";

/**
 * 文本段落区块：把一段 Markdown 正文作为页面里的一个区块。
 *
 * 存在的理由：对话里的绝大多数内容其实是**文字**（解释、结论、步骤），
 * 以前它们只能留在对话气泡里，转成页面时被整段丢掉。有了这个区块，
 * 「把对话导出成页面」才能把 AI 说过的话原样带进页面——
 * 图表负责数据，文本负责讲清楚数据是什么意思。
 *
 * 这里复用对话流的 Markdown 渲染器（react-markdown + remark-gfm），
 * 保证同一段文字在对话里和页面里长得一致。
 */
export const textSchema = z.object({
  title: z.string().optional().describe("段落小标题，留空则不显示"),
  // describe 刻意写长（> 60 字）：检视器据此把该字段渲染成多行 textarea，
  // 否则一段 Markdown 正文会被塞进单行输入框里，没法编辑。
  source: z
    .string()
    .describe(
      "Markdown 正文：支持标题、列表、表格、代码块与行内代码，可以写多行；这一段会原样渲染到页面里，用来解释背景、结论或步骤。",
    ),
  align: z
    .enum(["left", "center"])
    .default("left")
    .describe("正文对齐方式"),
});

export type TextProps = z.infer<typeof textSchema>;

export function TextBlock({ payload }: { payload: TextProps }) {
  const { title, source, align } = payload;

  return (
    <section
      // 间距对齐对话流：气泡是 px-4 py-3、块与块之间 space-y-2（8px）。
      // 之前这里是 px-8 py-12，两块文字之间会空出 96px，
      // 转出来的工件比对话里松散一大截。现在收到 py-3（12px），
      // 相邻两块文字间隔 24px，和对话里的观感接近。
      className="w-full px-4 py-3"
      style={{ background: "var(--loom-surface)" }}
    >
      {/* 40rem 与 builtin-blocks 里图形块的外框宽度一致：
          文字与图表在转换出来的工件里对齐同一条阅读宽度，
          也就更接近它们原本在对话里的样子（对话气泡 ≈ 620px）。 */}
      <div className={`mx-auto w-full max-w-[40rem] ${align === "center" ? "text-center" : ""}`}>
        {title ? (
          <h2
            className="mb-2 text-xl font-semibold tracking-tight"
            style={{ color: "var(--loom-heading)" }}
          >
            {title}
          </h2>
        ) : null}

        <div
          className="text-[15px] leading-relaxed"
          style={{ color: "var(--loom-body)" }}
        >
          <Markdown source={source ?? ""} />
        </div>
      </div>
    </section>
  );
}
