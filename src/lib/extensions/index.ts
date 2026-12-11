/**
 * 扩展作者的唯一入口：`import { registerBlock } from "@/lib/extensions"`。
 *
 * ⚠️ 这里**刻意不** re-export `./loader`。
 *
 * loader.ts 为了控制注册顺序，在顶层 `import "@/extensions"`（用户扩展入口）；
 * 而用户扩展又从本文件导入注册函数。一旦本文件把 loader 也拉进来，就成环：
 *
 *   loader.ts → @/extensions → 某个扩展文件 → @/lib/extensions → loader.ts
 *
 * 环回到 loader 时它还没求值完（正停在自己第 10 行的 import 上），
 * 于是 `registerBlock` / `registerPack` 这些导出绑定仍是 undefined，
 * 报错形态是 `Cannot read properties of undefined (reading 'registerPack')`
 * ——看堆栈会以为是"注册表没初始化"，实际是模块求值顺序。
 *
 * 所以本 barrel 只导出**无副作用的**部分（类型 + 注册 API）；
 * 需要加载编排（`ensureExtensions` / `snapshot`）的框架代码请用
 * `@/lib/extensions/loader`，**扩展文件永远不要导入它**。
 *
 * 完整排查过程见 docs/01-渲染与块管线/故障-扩展入口的循环依赖.md。
 */
export * from "./types";
export * from "./registry";
