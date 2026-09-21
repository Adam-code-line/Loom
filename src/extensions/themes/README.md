# extensions/themes

> 此目录当前没有真实示例可用 —— `registerTheme` 的内置消费者已经清理掉，
> 工作台的视觉走 `app/globals.css` + `src/lib/artifacts/themes.ts` 的工件预览主题，
> 与主题 token 表无关联。

如未来需要"全局换肤"，建议两条路：

1. **CSS 变量覆写**：在 `globals.css` 里定义新的 `--brand` / `--background` 等值，
   通过运行时给 `:root` 加 `data-theme="<id>"` 选择器切换。无需扩展机制。
2. **独立组件主题**：只换工件预览区的 `--loom-*` 语义变量，
   见 `src/lib/artifacts/themes.ts`，目前已有 4 套。

---

如果你仍然希望保留 registerTheme 作为扩展锚点（便于将来在用户库里挂自定义品牌色），
按下面模板写一个文件并在 `src/extensions/index.ts` 里加 import 即可：

```ts
import { registerTheme } from "@/lib/extensions/registry";

registerTheme({
  id: "my-corp",
  displayName: "公司主题",
  tokens: {
    // 提示词：token 名必须与 globals.css 或 PreviewFrame BASE_CSS 中已定义的变量名一致
    // 否则对实际 UI 无效（CSS 里没消费就不生效）。
    "--brand": "#2563",
  },
});
```

主题切换的生效方式：通过 CSS 变量 + 运行时给容器加 `data-theme="<id>"` 选择器，
无需重新编译。