# extensions/blocks

把你自定义的"块"放进来。每个 `.ts` / `.tsx` 文件只要调用 `registerBlock(...)` 就会被自动加载，无需修改框架代码。

示例：

```tsx
// extensions/blocks/my-poll.tsx
import { registerBlock } from "@/lib/extensions/registry";
import { z } from "zod";

registerBlock({
  kind: "my-poll",
  label: "投票",
  description: "让用户实时投票的轻量组件。",
  category: "content",
  schema: z.object({
    question: z.string(),
    options: z.array(z.object({ id: z.string(), label: z.string() })),
  }),
  render: ({ payload }) => <Poll {...payload} />,
});
```

块一旦注册就会：

1. 在 AI 系统提示词中自动出现（动态生成）
2. 出现在对话流中，并路由到你的 `render` 组件
3. 出现在检视器里，字段由 Zod schema 自动派生
