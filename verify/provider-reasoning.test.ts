/**
 * 思考模式回传契约（DeepSeek thinking mode）：
 *
 *   npx vitest run verify/provider-reasoning.test.ts
 *
 * 上游规则（api-docs.deepseek.com/guides/thinking_mode#tool-calls）：
 * 发生过工具调用的 assistant 消息，其 `reasoning_content` 必须在后续所有请求里
 * 原样回传；缺了直接 HTTP 400
 * （`The reasoning_content in the thinking mode must be passed back to the API`）。
 *
 * 这里用假 fetch + 假 SSE 帧验证两件事：
 *   1. Provider 把 `delta.reasoning_content` 解析成 StreamChunk.reasoning；
 *   2. 消息上的 `reasoning` 会被翻译回上游的 `reasoning_content`。
 */
import { afterAll, vi } from "vitest";

import { readFileSync } from "node:fs";

import { createOpenAICompatibleProvider } from "../src/lib/llm/providers/openai-compatible";
import type { ChatMessage, StreamChunk } from "../src/lib/extensions/types";

import { check, withEnv } from "./_harness";

/** 假网关：按 `nextFrames` 吐 SSE 帧，同时记下每次请求体供断言。 */
const requests: Array<{ url: string; body: Record<string, unknown> }> = [];
let nextFrames: string[] = [];

const sseBody = (frames: string[]): ReadableStream<Uint8Array> => {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const frame of frames) {
        controller.enqueue(encoder.encode(`data: ${frame}\n\n`));
      }
      controller.close();
    },
  });
};

vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
  requests.push({ url: String(url), body: JSON.parse(String(init.body)) });
  return new Response(sseBody(nextFrames), { status: 200 });
});
afterAll(() => vi.unstubAllGlobals());

const provider = createOpenAICompatibleProvider({
  id: "test-thinking",
  kind: "openai-compatible",
  displayName: "Test Thinking",
  baseUrl: "https://example.invalid",
  apiKeyEnv: "TEST_THINKING_KEY",
  defaultModels: [{ id: "test-model", displayName: "Test", supportsTools: true }],
});

const KEY = "test-thinking-key";

// ── 1. 思维链增量解析 ─────────────────────────────────────────
nextFrames = [
  `{"choices":[{"delta":{"reasoning_content":"先查资料"}}]}`,
  `{"choices":[{"delta":{"reasoning_content":"，再整理。"}}]}`,
  `{"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"read_doc","arguments":"{\\"docId\\":\\"d1\\"}"}}]}}]}`,
  `{"choices":[{"delta":{},"finish_reason":"tool_calls"}]}`,
];

const chunks: StreamChunk[] = [];
await withEnv({ TEST_THINKING_KEY: KEY }, async () => {
  for await (const chunk of await provider.streamChat({
    model: "test-model",
    messages: [{ role: "user", content: "帮我编译主题" }],
  })) {
    chunks.push(chunk);
  }
});

const reasoning = chunks.map((c) => c.reasoning ?? "").join("");
const calls = chunks.flatMap((c) => (c.toolCall ? [c.toolCall] : []));

check("思维链增量被解析成 StreamChunk.reasoning", reasoning === "先查资料，再整理。", reasoning);
check(
  "解析思维链不影响工具调用拼装",
  calls.length === 1 && calls[0].name === "read_doc",
  calls.map((c) => c.name).join(","),
);

// ── 2. 回传：reasoning → reasoning_content ─────────────────────
nextFrames = [`{"choices":[{"delta":{"content":"好的"},"finish_reason":"stop"}]}`];

const history: ChatMessage[] = [
  { role: "user", content: "帮我编译主题" },
  {
    role: "assistant",
    content: "",
    toolCalls: [{ id: "call_1", name: "read_doc", args: { docId: "d1" } }],
    reasoning: "先查资料，再整理。",
  },
  { role: "tool", content: "文档正文", toolCallId: "call_1" },
];

await withEnv({ TEST_THINKING_KEY: KEY }, async () => {
  for await (const _chunk of await provider.streamChat({
    model: "test-model",
    messages: history,
  })) {
    // 只关心请求体，消费掉流即可。
  }
});

const sentMessages = (requests.at(-1)?.body.messages ?? []) as Array<Record<string, unknown>>;

check(
  "带工具调用的 assistant 消息把 reasoning_content 原样回传",
  sentMessages[1]?.reasoning_content === "先查资料，再整理。",
  JSON.stringify(sentMessages[1] ?? null),
);
check(
  "tool 消息的 tool_call_id 与调用 id 对应",
  sentMessages[2]?.tool_call_id === "call_1",
  JSON.stringify(sentMessages[2] ?? null),
);

// ── 3. 没有思维链的消息不凭空造字段 ───────────────────────────
nextFrames = [`{"choices":[{"delta":{"content":"嗯"},"finish_reason":"stop"}]}`];

await withEnv({ TEST_THINKING_KEY: KEY }, async () => {
  for await (const _chunk of await provider.streamChat({
    model: "test-model",
    messages: [
      { role: "user", content: "你好" },
      { role: "assistant", content: "你好呀" },
    ],
  })) {
    // 同上，只关心请求体。
  }
});

const plainMessages = (requests.at(-1)?.body.messages ?? []) as Array<Record<string, unknown>>;

check(
  "普通轮次（无思考链）不带 reasoning_content",
  !("reasoning_content" in (plainMessages[1] ?? {})),
  JSON.stringify(plainMessages[1] ?? null),
);

// ── 4. 循环里每一处 assistant 追加都必须带上 reasoning ──────────
// 只要请求一直带 tools，上游（严格网关）会校验此前**所有** assistant 消息的
// reasoning_content；漏掉「只说话、不调工具」的空转轮同样 400。
// 这里按源码守住两处循环的每一行 append，避免以后新增分支时又漏。
const runnerSrc = readFileSync("src/lib/agent/runner.ts", "utf8");
const chatSrc = readFileSync("src/app/api/chat/route.ts", "utf8");

/** 源码里所有 `role: "assistant"` 的行，都必须包含 reasoning。 */
function everyAssistantCarriesReasoning(src: string): boolean {
  const lines = src
    .split(/\r?\n/)
    .filter((line) => line.includes('role: "assistant"'));
  return lines.length > 0 && lines.every((line) => line.includes("reasoning"));
}

check(
  "agent 循环：每一处 assistant 追加都带 reasoning（含空转轮）",
  everyAssistantCarriesReasoning(runnerSrc),
  runnerSrc
    .split(/\r?\n/)
    .filter((l) => l.includes('role: "assistant"'))
    .join(" | "),
);
check(
  "对话工具循环：assistant 追加带 reasoning",
  everyAssistantCarriesReasoning(chatSrc),
  chatSrc
    .split(/\r?\n/)
    .filter((l) => l.includes('role: "assistant"'))
    .join(" | "),
);
