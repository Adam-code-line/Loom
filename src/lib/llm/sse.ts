/**
 * 通用 SSE（Server-Sent Events）解析器。
 *
 * 大多数 LLM 网关（OpenAI、DeepSeek、Ollama、火山、智谱等）都遵循同一套 OpenAI-兼容
 * 的流式响应格式：以 `data: {json}\n\n` 分块，最后一帧是 `data: [DONE]`。
 * Anthropic 使用同样的 SSE 框架但事件类型不同，所以在 anthropic 适配里复用本解析器
 * 并按 event.type 分流。
 *
 * 该生成器对外：
 *   - 每条 yield 出去的是去掉了 `data: ` 前缀的纯字符串（不含尾部换行）。
 *   - 解析器在遇到 `[DONE]` 时主动返回（不抛错）。
 *   - 支持 AbortSignal：调用方取消时立刻终止读取并释放 reader。
 */
export async function* parseSSE(
  body: ReadableStream<Uint8Array>,
  signal?: AbortSignal,
): AsyncGenerator<string> {
  // 用 TextDecoder 一次构造，多次 decode 走 stream 模式以正确处理多字节字符切分。
  const reader = body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  try {
    while (true) {
      // 取消信号检测：用户在外部 AbortController 终止请求时立刻抛错，避免浪费算力。
      if (signal?.aborted) {
        throw new DOMException("请求已被取消", "AbortError");
      }
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      // SSE 帧之间用空行（\n\n）分隔，逐帧提取。
      let sep = buffer.indexOf("\n\n");
      while (sep !== -1) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "[DONE]") return; // 显式终止：不再产生任何帧。
          if (!data) continue;
          yield data;
        }
        sep = buffer.indexOf("\n\n");
      }
    }
  } finally {
    // 防止 reader 泄漏；即使出错也要还回去。
    reader.releaseLock();
  }
}