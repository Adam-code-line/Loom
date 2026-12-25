/**
 * 真实链路探针（末条为 assistant）：复现「最后一帧是只说话、不调工具的 assistant」时的 400。
 *
 *   npx tsx scripts/probe-reasoning-last-assistant.ts [modelId]
 *
 * 任务循环里的「整理思路」步之后，下一轮请求的**最后一条消息**正是这种 assistant。
 * 对照两组：不回传 / 回传该步的 reasoning。
 */
import { existsSync } from "node:fs";

import type {
  ChatMessage,
  StreamChunk,
  ToolCallRequest,
  ToolDefinition,
} from "../src/lib/extensions/types";

for (const file of [".env", ".env.local"]) {
  if (existsSync(file)) process.loadEnvFile(file);
}

async function consume(stream: AsyncIterable<StreamChunk>) {
  let text = "";
  let reasoning = "";
  const calls: ToolCallRequest[] = [];
  for await (const chunk of stream) {
    if (chunk.delta) text += chunk.delta;
    if (chunk.reasoning) reasoning += chunk.reasoning;
    if (chunk.toolCall) calls.push(chunk.toolCall);
  }
  return { text, reasoning, calls };
}

async function main() {
  const model = process.argv[2] ?? "deepseek-v4-pro";
  const { createOpenAICompatibleProvider } = await import(
    "../src/lib/llm/providers/openai-compatible"
  );
  const provider = createOpenAICompatibleProvider({
    id: "deepseek",
    kind: "openai-compatible",
    displayName: "deepseek",
    baseUrl: process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModels: [{ id: model, displayName: model, supportsTools: true }],
  });

  const tools: ToolDefinition[] = [
    {
      name: "read_doc",
      description: "按 docId 读取一篇文档的正文",
      parameters: {
        type: "object",
        properties: { docId: { type: "string" } },
        required: ["docId"],
      },
    },
  ];

  const base: ChatMessage[] = [
    { role: "system", content: "你是知识库助手，先调 read_doc 读文档，再总结。" },
    { role: "user", content: "请读 d1 并总结。" },
  ];

  const step1 = await consume(
    await provider.streamChat({ model, messages: base, tools, maxTokens: 1024 }),
  );
  console.log(`[probe] 第1步 calls=${step1.calls.length} reasoning=${step1.reasoning.length}字`);
  if (step1.calls.length === 0) return;

  const afterTool: ChatMessage[] = [
    ...base,
    {
      role: "assistant",
      content: step1.text,
      toolCalls: step1.calls,
      ...(step1.reasoning ? { reasoning: step1.reasoning } : {}),
    },
    ...step1.calls.map((c) => ({
      role: "tool" as const,
      content: "《文档》正文：血糖偏高，建议复查。",
      toolCallId: c.id,
    })),
    { role: "user", content: "先只回复一句「已读完」，不要调用工具。" },
  ];
  const step2 = await consume(
    await provider.streamChat({ model, messages: afterTool, tools, maxTokens: 256 }),
  );
  console.log(
    `[probe] 第2步(只说话) text=${step2.text.length} reasoning=${step2.reasoning.length}字 calls=${step2.calls.length}`,
  );

  // 关键：请求的最后一条就是这条 idle assistant（不带 trailing user）
  for (const passBack of [false, true]) {
    const idle: ChatMessage = {
      role: "assistant",
      content: step2.text || "已读完。",
      ...(passBack && step2.reasoning ? { reasoning: step2.reasoning } : {}),
    };
    try {
      const out = await consume(
        await provider.streamChat({
          model,
          messages: [...afterTool, idle],
          tools,
          maxTokens: 256,
        }),
      );
      console.log(`[probe] 末条 assistant 回传=${passBack}：成功 text=${out.text.length}`);
    } catch (e) {
      console.log(
        `[probe] 末条 assistant 回传=${passBack}：失败 ${(e as Error).message.slice(0, 260)}`,
      );
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
