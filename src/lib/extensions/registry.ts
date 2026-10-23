import type {
  AnyBlockSpec,
  AnyToolSpec,
  BlockSpec,
  ProviderSpec,
  Theme,
} from "./types";

/**
 * Central in-memory registries for all extension kinds.
 *
 *   - Users extend Loom by writing files under `src/extensions/` that call
 *     `registerBlock(...)` / `registerProvider(...)` / `registerTheme(...)`.
 *   - `loader.ts` brings the import graph alive (via static imports + the
 *     `src/extensions/index.ts` aggregator) and feeds the registries here.
 *   - Everything else (scheduler, inspector, chat, prompt builder) only reads
 *     from these registries — it never imports concrete block/provider files.
 *
 * Keeping the registry as a single source of truth makes HMR and server
 * restarts behave deterministically (`__resetAllRegistries` is the reset hook).
 */

const blocks = new Map<string, AnyBlockSpec>();
const providers = new Map<string, ProviderSpec>();
const themes = new Map<string, Theme>();
const tools = new Map<string, AnyToolSpec>();

/* ----------------------- 惰性初始化 ----------------------- */

let initializer: (() => void) | null = null;

/**
 * 由 `loader.ts` 在模块求值时注入"如何加载扩展"。
 *
 * 为什么需要这个间接层：注册表不能直接 import loader（loader 会 import 各个
 * 区块组件，而组件又要 import 注册表，形成环）。但"只读入口"又必须保证数据已就绪，
 * 否则会出现最难查的一类 bug——同样一个页面，从首页进来是 4 个 provider，
 * 刷新一下变成 0 个，因为初始化恰好没跑。
 *
 * 注入的是 loader 的 `ensureExtensions`（带自己的幂等标记），而不是裸的
 * `loadExtensions`：这样"只读入口触发的加载"和"API 路由触发的加载"共用同一个
 * 标记位，不会把已经注册好的区块清掉重来（那会刷一屏 override 告警）。
 */
export function setRegistryInitializer(fn: () => void): void {
  initializer = fn;
}

/** 确保注册表已灌过数据。幂等，且在没有 initializer 时安静地什么都不做。 */
function ensureReady(): void {
  initializer?.();
}

/* ----------------------- Blocks ----------------------- */

export function registerBlock(spec: AnyBlockSpec): void {
  if (blocks.has(spec.kind)) {
    // eslint-disable-next-line no-console
    console.warn(`[loom] block "${spec.kind}" is being overridden.`);
  }
  blocks.set(spec.kind, spec);
}

export function getBlock<P = unknown>(kind: string): BlockSpec<P> | undefined {
  return blocks.get(kind) as BlockSpec<P> | undefined;
}

export function listBlocks(): AnyBlockSpec[] {
  return Array.from(blocks.values());
}

/* ----------------------- Providers ----------------------- */

export function registerProvider(spec: ProviderSpec): void {
  if (providers.has(spec.id)) {
    // eslint-disable-next-line no-console
    console.warn(`[loom] provider "${spec.id}" is being overridden.`);
  }
  providers.set(spec.id, spec);
}

export function getProvider(id: string): ProviderSpec | undefined {
  return providers.get(id);
}

export function listProviders(): ProviderSpec[] {
  return Array.from(providers.values());
}

/* ----------------------- Themes ----------------------- */

export function registerTheme(theme: Theme): void {
  if (themes.has(theme.id)) {
    // eslint-disable-next-line no-console
    console.warn(`[loom] theme "${theme.id}" is being overridden.`);
  }
  themes.set(theme.id, theme);
}

export function getTheme(id: string): Theme | undefined {
  return themes.get(id);
}

export function listThemes(): Theme[] {
  return Array.from(themes.values());
}

/* ----------------------- Tools ----------------------- */

export function registerTool(spec: AnyToolSpec): void {
  if (tools.has(spec.name)) {
    // eslint-disable-next-line no-console
    console.warn(`[loom] tool "${spec.name}" is being overridden.`);
  }
  tools.set(spec.name, spec);
}

export function getTool(name: string): AnyToolSpec | undefined {
  return tools.get(name);
}

export function listTools(): AnyToolSpec[] {
  return Array.from(tools.values());
}

/* ----------------------- 来源（内置 / 用户扩展） ----------------------- */

export type ExtensionSource = "builtin" | "extension";

/**
 * 每个已注册项的来源登记表。
 *
 * 为什么不能"谁注册就自动算谁的"：Registry 只拿到一个 BlockSpec / ProviderSpec，
 * 从对象本身无法反推它定义在 framework 里还是 src/extensions/ 下。而扩展管理页
 * 恰恰要展示"这条是内置还是用户扩展"——否则用户扩展伪装成内置项，扩展机制就白做了。
 *
 * 判定方式：`builtins.ts` 把内置项灌完后调用一次 `markRegisteredAsBuiltin()` 打快照。
 * loader 的 import 顺序（reset → builtins → @/extensions）保证这次快照只覆盖内置项，
 * 此后注册的一律算用户扩展。**这也是那条顺序约束不可随意调整的原因之一。**
 */
const sources = new Map<string, ExtensionSource>();

function sourceKey(kind: string, name: string): string {
  return `${kind}:${name}`;
}

/** 把"此刻注册表里已有的项"标记为内置。由 builtins.ts 在结尾调用一次。 */
export function markRegisteredAsBuiltin(): void {
  for (const kind of blocks.keys()) sources.set(sourceKey("block", kind), "builtin");
  for (const id of providers.keys()) sources.set(sourceKey("provider", id), "builtin");
  for (const id of themes.keys()) sources.set(sourceKey("theme", id), "builtin");
  for (const name of tools.keys()) sources.set(sourceKey("tool", name), "builtin");
}

/** 查询某个扩展项的来源；未登记即视为用户扩展（它们是后注册的那一批）。 */
export function extensionSource(kind: string, name: string): ExtensionSource {
  return sources.get(sourceKey(kind, name)) ?? "extension";
}

/* ----------------------- Diagnostics ----------------------- */

export interface RegistryStats {
  blocks: number;
  providers: number;
  themes: number;
  tools: number;
}

/**
 * Live stats used by the marketing page header to brag about extension counts.
 *
 * 这是个服务端渲染路径上的只读入口（首页是 RSC），必须自己确保注册表就绪——
 * 否则"由注册表驱动"那一栏会稳定显示 0 个块 / 0 个模型，看起来像扩展机制坏了。
 */
export function registryStats(): RegistryStats {
  ensureReady();
  return {
    blocks: blocks.size,
    providers: providers.size,
    themes: themes.size,
    tools: tools.size,
  };
}

/**
 * Test / dev-only reset hook. Used by `loader.ts`.
 */
export function __resetAllRegistries(): void {
  blocks.clear();
  providers.clear();
  themes.clear();
  tools.clear();
  sources.clear();
}
