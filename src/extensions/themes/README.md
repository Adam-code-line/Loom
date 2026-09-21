# extensions/themes

主题即 CSS 变量。注册一个新主题，UI 全站会立刻切换。

```ts
import { registerTheme } from "@/lib/extensions/registry";

registerTheme({
  id: "my-corp",
  displayName: "公司主题",
  tokens: {
    "--brand-from": "#0066FF",
    "--brand-via":  "#3385FF",
    "--brand-to":   "#003D99",
  },
});
```

主题切换是通过修改 `:root` 的 CSS 变量实现的，无需重新编译。
