import { registerBuiltinProviders } from "@/lib/llm/providers";
import { registerBuiltinBlocks } from "@/lib/chat/builtin-blocks";
import { registerBuiltinLayoutBlocks } from "@/components/blocks";
import { defaultTheme } from "@/themes/default";
import { gradientTheme } from "@/themes/gradient";

import { markRegisteredAsBuiltin, registerTheme } from "./registry";

/**
 * 注册**全部内置扩展**：主题 → Provider → 协议块 → 布局区块。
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
 * 注意：主题（themes/default、themes/gradient）只是模块级导出的常量对象，
 * 不做自注册，因此必须在这里显式 registerTheme。
 */
registerTheme(defaultTheme);
registerTheme(gradientTheme);
registerBuiltinProviders();
registerBuiltinBlocks();
registerBuiltinLayoutBlocks();

// 打快照：此刻注册表里的全部内容都是内置的。
// 用户扩展（@/extensions）在 loader 的 import 顺序里排在本模块之后，
// 因此它们不会被误标成内置 —— 这个调用位置是顺序约束的一部分，不要上移。
markRegisteredAsBuiltin();
