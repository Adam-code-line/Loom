import { registerBlock } from "@/lib/extensions/registry";
import { z } from "zod";

/**
 * 用户扩展块示例：三档定价卡。
 *
 * 这是"参考实现"——展示了写一个 BlockSpec 的最小步骤：
 *
 *   1. 用 zod 写 payload schema（解析器会用它校验 LLM 给的 JSON）
 *   2. 写 render 函数（拿到 payload，渲染 React 组件）
 *   3. 调用 registerBlock(spec) 注册到中央 Registry
 *
 * AI 输出约定（举例）：
 *
 *   ```component
 *   {
 *     "blockKind": "pricing-card",
 *     "props": {
 *       "title": "选择适合你的方案",
 *       "plans": [
 *         { "name": "个人版", "price": "¥0/月", "features": ["5 次对话", "1 个模型"] },
 *         { "name": "专业版", "price": "¥29/月", "features": ["无限对话", "全部模型", "扩展支持"], "highlight": true },
 *         { "name": "企业版", "price": "联系我们", "features": ["SSO", "私有部署", "SLA"] }
 *       ]
 *     }
 *   }
 *   ```
 *
 * 注意：扩展块被 component 块"包裹"——ComponentBlock 解析 blockKind 后才会到这里。
 */
const planSchema = z.object({
  name: z.string(),
  price: z.string(),
  features: z.array(z.string()),
  highlight: z.boolean().optional(),
});

registerBlock({
  kind: "pricing-card",
  label: "价格卡",
  description: "三档定价卡，常用于落地页中部。",
  category: "layout",
  schema: z.object({
    title: z.string(),
    plans: z.array(planSchema).min(1),
  }),
  // example 不是装饰：提示词里的块示例、区块库"添加"时的初始 payload
  // 都来自它，少一个字段模型就可能照着写出渲染不出来的块。
  example: {
    title: "订阅方案",
    plans: [
      { name: "个人版", price: "¥0 / 月", features: ["5 个会话", "Markdown 渲染"] },
      { name: "专业版", price: "¥39 / 月", features: ["无限会话", "文档定稿"], highlight: true },
    ],
  },
  render: ({ payload }) => {
    const { title, plans } = payload as {
      title: string;
      plans: Array<{
        name: string;
        price: string;
        features: string[];
        highlight?: boolean;
      }>;
    };
    // 配色同样走 --loom-* 语义变量：扩展块与内置块使用同一套主题 Token，
    // 因此它在工作台预览里也会跟着主题切换换肤，不需要框架做任何适配。
    return (
      <div
        className="my-4 rounded-2xl border p-6 shadow-sm"
        style={{
          borderColor: "var(--loom-border)",
          background: "var(--loom-surface-alt)",
        }}
      >
        <h3
          className="mb-4 text-base font-semibold"
          style={{ color: "var(--loom-heading)" }}
        >
          {title}
        </h3>
        <div className="grid gap-4 md:grid-cols-3">
          {plans.map((plan) => (
            <div
              key={plan.name}
              className="flex flex-col rounded-xl border p-4"
              style={
                plan.highlight
                  ? {
                      borderColor: "var(--loom-strong)",
                      background: "var(--loom-strong)",
                      color: "var(--loom-strong-fg)",
                    }
                  : {
                      borderColor: "var(--loom-border)",
                      background: "var(--loom-surface)",
                      color: "var(--loom-heading)",
                    }
              }
            >
              <div className="text-sm font-medium">{plan.name}</div>
              <div className="mt-1 text-2xl font-semibold">{plan.price}</div>
              <ul className="mt-3 space-y-1.5 text-sm">
                {plan.features.map((f) => (
                  <li key={f} className="flex items-start gap-2">
                    <span aria-hidden>·</span>
                    <span>{f}</span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    );
  },
});