// ⚠️ 顺序敏感 —— 这里的 import 排列就是优先级本身（Registry 用 Map.set，后写者胜）：
//   1. ./reset      —— 先清空。否则用户扩展开机注册的内容会被随后的清空抹掉。
//   2. ./builtins   —— 内置主题 / Provider / 协议块 / 布局区块。
//   3. @/extensions —— 用户扩展最后注册，因此可用同名 kind / id 覆盖内置实现。
//
// ESM 的 import 提升决定了顺序**只能**写在 import 列表里：函数体永远晚于所有依赖求值。
// 踩坑细节见 ./reset.ts 与 ./builtins.ts 的文件说明。
//
// ⚠️ 扩展文件**不要**导入本文件（也不要导入任何 re-export 了本文件的入口）：
// 本文件顶层 import 了 @/extensions，扩展文件再 import 回来就成环，
// 环回到这里时模块还没求值完，注册函数全是 undefined。
// 扩展请用 `@/lib/extensions`（它只到 ./registry，不带副作用）。
import "./reset";
import "./builtins";
import "@/extensions";

import {
  registerBlock,
  registerProvider,
  registerTheme,
  registerTool,
  registerPack,
  setRegistryInitializer,
  listBlocks,
  listProviders,
  listThemes,
  listPacks,
} from "./registry";
import type {
  BlockSpec,
  ExtensionPack,
  ProviderSpec,
  Theme,
  ToolSpec,
} from "./types";

let ready = false;

/**
 * 启动 Loom 的扩展层。
 *
 * 真正的工作在模块求值时就已经完成了（见文件顶部的 import 编排），因此这里**刻意不做注册**：
 *   1. 顺序只能由 import 排列表达，函数体表达不了（ESM import 提升）；
 *   2. 如果在这里重灌内置项，反而会把已注册的用户扩展覆盖掉 —— 正是我们要避免的方向。
 *
 * 保留该函数是因为 instrumentation.ts / HMR / ensureExtensions 都以它为契约。
 * 它现在承担的是"哨兵"职责：万一有人改动了 import 链导致注册表没被灌上，这里会立刻报警，
 * 而不是让整个扩展机制静默失效。
 */
export function loadExtensions(): void {
  if (listBlocks().length === 0 || listProviders().length === 0) {
    console.warn(
      "[loom] 扩展注册表为空 —— 请检查 extensions/loader.ts 顶部 import 链：./reset → ./builtins → @/extensions",
    );
  }
}

/**
 * 扩展层的一次性引导（服务端与浏览器通用）。
 *
 * 为什么不能只依赖 instrumentation.ts：
 *   Next.js 会为 instrumentation 单独打包，它的模块实例与 Route Handler / 组件
 *   并不共享内存——实测中它的 register() 里注册的 Registry 在 /api/models 里是空的。
 *   因此所有"读 Registry"的服务端入口都要自己确保一次，而不是假设别人已经准备好。
 *
 * 幂等：`ready` 标记保证只引导一次，重复调用直接返回。
 */
export function ensureExtensions(): void {
  if (ready) return;
  ready = true;
  loadExtensions();
}

/**
 * 兼容旧命名。客户端侧（ExtensionsBootstrap）用它表达"浏览器里那份 Registry"，
 * 实现与 ensureExtensions 完全相同：Registry 是进程/页面内的内存单例，
 * 不存在"服务端那份"和"客户端那份"之外的区别。
 */
export const ensureClientExtensions = ensureExtensions;

// 把"如何加载"告诉注册表，让 registryStats() 这类只读入口能自行确保数据就绪。
// 注入 ensureExtensions 而不是裸的 loadExtensions：两者共用同一个幂等标记。
setRegistryInitializer(ensureExtensions);

/**
 * 返回当前 Registry 的快照（数量），便于首页与扩展管理页做"扩展数量徽章"。
 */
export function snapshot(): { blocks: number; providers: number; themes: number } {
  return {
    blocks: listBlocks().length,
    providers: listProviders().length,
    themes: listThemes().length,
  };
}

// 这些重新导出是给**框架代码**用的（`@/lib/extensions/loader`）。
// 扩展作者请写 `import { registerBlock } from "@/lib/extensions"` —— 那个入口只到
// ./registry，不经过本文件，因此不会形成循环依赖（见文件顶部说明）。
export {
  registerBlock,
  registerProvider,
  registerTheme,
  registerTool,
  registerPack,
  listPacks,
};
export type { BlockSpec, ProviderSpec, Theme, ToolSpec, ExtensionPack };
