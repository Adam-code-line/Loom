"use client";

/**
 * Excalidraw 的装载层：`WhiteboardCanvas` 经 nextDynamic 懒加载本文件，
 * 这里是**全项目唯一直接 import `@excalidraw/excalidraw` JS 与样式的地方**
 * （WhiteboardCanvas 里对模块的动态 import 只为导出 PNG 复用同一 chunk）。
 *
 * 在这一层完成三件与画板产品形态强相关的事（2026-11-28 用户反馈）：
 * 1. **界面一律中文**（`langCode="zh-CN"`，Excalidraw 自带语言包）——
 *    默认英文界面与站内语言不符；
 * 2. **只剔除官方外链广告**：照抄 Excalidraw 的默认主菜单结构，
 *    仅删掉 `Group("Excalidraw links")` + `Socials`（GitHub / Follow us /
 *    Discord 这类站外推广）与协作入口。帮助、清空画布、深色模式、
 *    画布背景等无外链功能**全部保留**，Library 面板也照旧可用。
 * 3. **移除"查找画布内容"**：0.18.1 的 zh-CN 语言包缺 `search.*` 词条
 *    （0.18 新增的功能），界面回退英文（Find on canvas / Find text on
 *    canvas…）。上游不补词条就换不掉，按用户要求整个下线：主菜单不渲染
 *    该项，剩余入口（右上角放大镜、侧栏搜索 tab、Ctrl+F）在 globals.css
 *    与本文件的快捷键拦截里一并关掉。上游补齐中文包后可恢复。
 */
import { Excalidraw, MainMenu } from "@excalidraw/excalidraw";
import type { ComponentProps } from "react";

// 0.18 起 JS 不再注入样式，官方要求手动引一次（否则工具栏/画布布局错乱）。
// 样式大多作用域在 .excalidraw 下；*.css 副作用导入的 TS 声明在 src/global.d.ts。
import "@excalidraw/excalidraw/index.css";

type ExcalidrawProps = ComponentProps<typeof Excalidraw>;

export default function WhiteboardCore(props: ExcalidrawProps) {
  const canvasActions = props.UIOptions?.canvasActions;
  return (
    // onKeyDownCapture 拦掉 Ctrl/Cmd+F：查找的最后一个入口（快捷键）。
    // Excalidraw 在容器上监听 keydown，React 捕获阶段先到，拦下就不会
    // 打开那个回退英文的搜索面板。画板聚焦时拦浏览器页内查找也是官方语义。
    <div
      className="h-full w-full"
      onKeyDownCapture={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          e.stopPropagation();
        }
      }}
    >
      <Excalidraw {...props} langCode="zh-CN">
        <MainMenu>
          {/* 与官方 DefaultMainMenu 同序同项，差别有二：外链组不渲染；
              SearchMenu 不渲染（zh-CN 语言包缺 search.* 词条，见头注释）。
              被 UIOptions 关掉的项（导入/导出/另存为）组件自身会返回 null。 */}
          <MainMenu.DefaultItems.LoadScene />
          <MainMenu.DefaultItems.SaveToActiveFile />
          {canvasActions?.export ? <MainMenu.DefaultItems.Export /> : null}
          {canvasActions?.saveAsImage ? <MainMenu.DefaultItems.SaveAsImage /> : null}
          <MainMenu.DefaultItems.Help />
          <MainMenu.DefaultItems.ClearCanvas />
          <MainMenu.Separator />
          {/* 官方这里插的是 Group("Excalidraw links") + Socials：
              GitHub / Follow us / Discord 等站外推广，整组剔除。 */}
          <MainMenu.DefaultItems.ToggleTheme allowSystemTheme={false} />
          <MainMenu.DefaultItems.ChangeCanvasBackground />
        </MainMenu>
      </Excalidraw>
    </div>
  );
}
