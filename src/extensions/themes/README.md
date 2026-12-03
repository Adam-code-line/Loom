# extensions/themes

> 此目录当前没有真实示例可用 —— `registerTheme` 的内置消费者已经清理掉，
> 应用界面的视觉走 `src/lib/theme/tokens.ts`（主题色唯一来源），
> 页面区块的 `--loom-*` 语义变量默认值也在那里，两者都与这个扩展点无关联。

如未来需要"全局换肤"，建议两条路：

1. **CSS 变量覆写**：在 `src/lib/theme/tokens.ts` 的变量表里加一套值
   （或在运行时给 `:root` 加 `data-theme="<id>"` 选择器并覆写同名变量）。
   注意变量本身定义在 `tokens.ts`，`globals.css` 已经不再持有任何色值。
2. **独立区块主题**：只换页面区块的 `--loom-*` 语义变量，
   见 `src/lib/theme/tokens.ts` 的 `PREVIEW_TOKEN_DEFAULTS`。

---

如果你仍然希望保留 registerTheme 作为扩展锚点（便于将来在用户库里挂自定义品牌色），
按下面模板写一个文件并在 `src/extensions/index.ts` 里加 import 即可：

```ts
import { registerTheme } from "@/lib/extensions/registry";

registerTheme({
  id: "my-corp",
  displayName: "公司主题",
  tokens: {
    // 提示词：token 名必须与 src/lib/theme/tokens.ts 里已定义的变量名一致
    // 否则对实际 UI 无效（CSS 里没消费就不生效）。
    // 注意颜色变量的格式：
    //   --brand / --primary / --background 这类是 **HSL 分量**（H S% L%），
    //   因为消费方写的是 hsl(var(--brand)) —— 塞 hex 会直接失效。
    //   要换品牌色，最省事的做法是引用色阶：BRAND_HSL[600]
    "--brand": BRAND_HSL[600],
    // 而区块的 --loom-* 是普通颜色值（hex），因为区块直接把它当 color 用。
    "--loom-btn": "#0f172a",
  },
});
```

主题切换的生效方式：通过 CSS 变量 + 运行时给容器加 `data-theme="<id>"` 选择器，
无需重新编译。
