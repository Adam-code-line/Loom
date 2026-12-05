import type { Plugin, PluginKey } from "@tiptap/pm/state";

import type { LiveEditor } from "./blocknote-schema";

/**
 * BlockNote 没公开 TipTap 的插件注册口，但运行时实例上有：
 * `registerPlugin` / `unregisterPlugin`。查找/行号两个装饰器插件共用这层
 * 适配，避免各自写一次 `as unknown as`（升级 BN 时只需要改这里）。
 */
export interface BnPluginHost {
  registerPlugin: (plugin: Plugin) => unknown;
  unregisterPlugin: (key: PluginKey) => unknown;
}

export function getBnPluginHost(editor: LiveEditor): BnPluginHost | null {
  return (editor as unknown as { _tiptapEditor?: BnPluginHost })._tiptapEditor ?? null;
}
