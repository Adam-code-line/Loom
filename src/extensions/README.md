# src/extensions

Loom 的用户扩展点。代码真实路径位于 `src/extensions/`，不在仓库根 `extensions/`——这样可以被 Next.js 静态解析并参与热更新。

子目录对应四种扩展类型：

| 目录 | 作用 | API |
| --- | --- | --- |
| `blocks/`   | 对话块组件（AI 可调用） | `registerBlock(...)` |
| `providers/` | LLM 供应商（OpenAI / Anthropic / 国产 / 本地） | `registerProvider(...)` |
| `themes/`  | 视觉主题（CSS 变量级）   | `registerTheme(...)` |
| `tools/`   | AI 可调用的副作用工具       | `registerTool(...)`（后续里程碑） |

每次新增文件后，到 [`./index.ts`](./index.ts) 里加一行 `import "./xxx/your-file";` 即可被激活。

详见各子目录的 README。
