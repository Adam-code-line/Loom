/// <reference types="next" />

// Next 的 types/global.d.ts 只声明了 *.module.css，
// TS 6 默认开启 noUncheckedSideEffectImports 后，普通 CSS 副作用导入会报 TS2882。
// 这里补齐声明，保留该检查对扩展注册等副作用导入的保护。
declare module "*.css";

// turndown-plugin-gfm 没有官方类型包，按实际导出补最小声明（只用到 gfm）。
declare module "turndown-plugin-gfm" {
  import type TurndownService from "turndown";
  export const gfm: TurndownService.Plugin[];
  export const tables: TurndownService.Plugin;
  export const strikethrough: TurndownService.Plugin;
  export const taskListItems: TurndownService.Plugin;
}
