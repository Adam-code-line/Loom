"use client";

import { useEffect } from "react";

import { codeLineNumbersKey, codeLineNumbersPlugin } from "./bn-code-lines";
import { getBnPluginHost } from "./bn-plugin-host";
import type { LiveEditor } from "./blocknote-schema";

/**
 * 给 BlockNote 编辑面挂代码块行号插件（D4）。
 *
 * 插件始终挂载（行号是否可见交给 `<html data-code-line-numbers>`），
 * 这样切换偏好只是 CSS 开关，不需要动编辑器状态、不会重排文档。
 */
export function useBnCodeLines(editor: LiveEditor): void {
  useEffect(() => {
    const host = getBnPluginHost(editor);
    if (!host) return;
    host.registerPlugin(codeLineNumbersPlugin);
    return () => {
      host.unregisterPlugin(codeLineNumbersKey);
    };
  }, [editor]);
}
