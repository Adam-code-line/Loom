# extensions/providers

把私有 / 国产 / OpenAI-兼容的 LLM 提供商注入 Loom。

只要实现 `ProviderSpec` 接口并调用 `registerProvider(...)`，模型下拉、对话路由、token 统计都会立刻看到它。

OpenAI-兼容（DeepSeek、火山引擎、智谱、月之暗面、Ollama 等）只需要：

```ts
registerProvider({
  id: "your-provider",
  kind: "openai-compatible",
  displayName: "你的供应商",
  baseUrl: "https://your-endpoint/v1",
  listModels: () => [{ id: "model-id", displayName: "模型名" }],
  streamChat: async () => yourStreamImplementation(),
});
```

完整字段见 `src/lib/extensions/types.ts`。
