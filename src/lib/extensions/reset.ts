import { __resetAllRegistries } from "./registry";

/**
 * 注册表清空动作 —— 必须是一个**独立模块**，而且必须被 `loader.ts` 第一个 import。
 *
 * 这里踩过一个真实且很隐蔽的坑，值得写清楚：
 *
 *   ES Module 的 import 是提升的（hoisted），其求值顺序是"深度优先、按声明顺序"。
 *   也就是说 `loader.ts` 顶部的 `import "@/extensions"` 一定在 `loadExtensions()`
 *   这个函数体之前执行。用户扩展是在模块顶层调用 `registerBlock(...)` 的，
 *   所以它们会**先**注册；如果 `loadExtensions()` 里再调 `__resetAllRegistries()`，
 *   就会把刚注册好的用户扩展全部清空，而模块已经被缓存、不会重新求值 ——
 *   结果是"扩展机制看起来接入了，实际上一个用户扩展都不生效"。
 *
 * 修法：把"清空"提前成一个独立的模块依赖，让求值顺序变成
 *
 *     reset → 内置主题 → @/extensions（用户扩展）→ loadExtensions()（内置 Provider/块）
 *
 * 于是"先清空、后注册"成立，用户扩展得以保留。
 *
 * 为什么清空写成模块副作用而不是 loadExtensions() 里的一行：
 *   它只需要在进程启动（或 HMR 重新求值本模块）时发生一次。
 *   `ensureExtensions()` 自己的 `ready` 标记保证了重复调用不会重灌，
 *   因此 loadExtensions() 不需要再承担"清理"这份职责。
 */
__resetAllRegistries();
