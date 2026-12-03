import { registerBuiltinProviders } from "@/lib/llm/providers";
import { registerBuiltinBlocks } from "@/lib/chat/builtin-blocks";
import { registerBuiltinTools } from "@/lib/chat/builtin-tools";
import { registerBuiltinLayoutBlocks } from "@/components/blocks";

import { markRegisteredAsBuiltin, registerPack } from "./registry";

/**
 * 注册**全部内置扩展**：Provider → 协议块 → 布局区块。
 *
 * 为什么这是一个模块副作用，而不是 `loadExtensions()` 里的几行调用：
 *
 *   注册顺序决定了"同名谁覆盖谁"（Registry 用 Map.set，后写者胜）。
 *   我们希望的顺序是 **内置 → 用户扩展**，这样用户才能用一个同名的
 *   provider / block 覆盖内置实现（例如把内置 `openai` 指向自建代理）。
 *
 *   但 ESM 的 import 是提升的：只要用户扩展是通过 `import "@/extensions"`
 *   拉进来的，它的模块体就一定早于 loader 的函数体执行。也就是说
 *   "在函数里注册内置项"天然会排在用户扩展**之后**，覆盖方向正好反了。
 *
 *   把内置注册也变成一个模块副作用、并让 loader 按 `reset → builtins → @/extensions`
 *   的顺序 import，顺序就完全由 import 排列决定，符合直觉且可读。
 *
 * 主题不在这里注册：内置主题的 `--brand-from/-via/-to` token 没有任何渲染器消费；
 * 页面区块（hero / features …）的品牌主题在 `lib/theme/tokens.ts` 的 `--loom-*`
 * 默认值里；用户要换主题就在 `src/extensions/themes/` 下 registerTheme
 * （占位，里程碑 7 之前不会真用上）。
 */
registerBuiltinProviders();
registerBuiltinBlocks();
registerBuiltinTools();
registerBuiltinLayoutBlocks();

/**
 * 内置内容也声明成一个包。
 *
 * register 是空的：上面的四个函数已经注册过了，这里只补一份**声明**——
 * 让"装了什么"这个问句对所有内容都有答案，而不是内置项在包列表里缺席。
 * 它不申请任何能力，因此永远 active。
 */
registerPack({
  id: "loom-core",
  name: "Loom 核心",
  version: "1.0.0",
  description: "内置块（Markdown / 图表 / 画布 / 表格 / 表单 / 三维场景）、内置 Provider 与 emit_* 工具。",
  register() {
    // 内容由上面的 registerBuiltin* 注册，这里不需要再做一遍。
  },
});

// 打快照：此刻注册表里的全部内容都是内置的。
// 用户扩展（@/extensions）在 loader 的 import 顺序里排在本模块之后，
// 因此它们不会被误标成内置 —— 这个调用位置是顺序约束的一部分，不要上移。
markRegisteredAsBuiltin();
