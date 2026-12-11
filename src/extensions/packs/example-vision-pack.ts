// 从 `@/lib/extensions`（而不是 `@/lib/extensions/loader`）导入是**必须的**：
// loader 顶层 import 了本文件所在的扩展入口，再从 loader 导入就成环，
// 环回去时 loader 还没求值完，registerPack 会是 undefined。
// 详见 docs/01-渲染与块管线/故障-扩展入口的循环依赖.md。
import { registerPack, registerTool } from "@/lib/extensions";
import { z } from "zod";

/**
 * 扩展包示例：**带能力声明**的那种。
 *
 * 这个包注册一个"看图说话"的工具，它需要宿主提供 vision 能力。
 * 默认能力集里没有 vision（见 registry.ts：视觉取决于当前模型，加载期判断不了），
 * 所以这个包默认**降级**——工具不会被注册，模型也就看不到它。
 *
 * 这正是能力声明要解决的问题：没有它，这个工具照样注册成功、出现在工具清单里，
 * 模型高高兴兴调用，然后炸在"宿主其实不支持看图"上。
 * 有了它，加载阶段就明确降级，并把原因留在 `/api/extensions` 里。
 *
 * 想看它激活：在 .env.local 里写 `LOOM_CAPABILITIES=network,storage,tools,vision` 再重启。
 * 想看"显式禁用"那条路径：`LOOM_DISABLE_PACKS=example-vision-pack`。
 */
registerPack({
  id: "example-vision-pack",
  name: "示例：视觉能力包",
  version: "0.1.0",
  description:
    "演示 requires 声明与降级：宿主提供 vision 时才注册看图工具；否则在扩展清单里明说缺什么。",
  requires: ["vision"],

  register() {
    // 只有能力满足时才会走到这里，所以 register 里不需要再判断一次。
    registerTool({
      name: "describe_image",
      description:
        "读取一张图片并描述它的内容。用户给了图片地址、需要知道图里是什么时用。",
      parameters: z.object({
        url: z.string().describe("图片地址"),
        question: z
          .string()
          .optional()
          .describe("想从图里知道什么；不填就做整体描述"),
      }),

      async execute({ url, question }) {
        // 真实实现里换成本身的视觉模型调用；这里只返回一段占位文字，
        // 让整条"工具 → 文字结果 → 模型继续"的多步循环可以被演示。
        return {
          text: `（示例包）已接收图片 ${url}${question ? `，问题是：${question}` : ""}。` +
            `真实实现请在 register() 里接视觉模型。`,
        };
      },
    });
  },
});
