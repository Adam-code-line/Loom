/**
 * 语义生成解析探针（一次性排查工具）：对一份文档跑真实模型调用，
 * 打印模型原文，看为什么 parseSemanticsResponse 判 invalid_output。
 * 用法：npx tsx scripts/probe-semantics.ts <docId>
 */
import { PrismaClient } from "@prisma/client";

import { registerBuiltinProviders } from "../src/lib/llm/providers";
import { buildSemanticsPrompt, parseSemanticsResponse, resolveSemanticsModel } from "../src/lib/context/semantics";

const prisma = new PrismaClient();

async function main() {
  registerBuiltinProviders();
  const docId = process.argv[2];
  const doc = await prisma.document.findUnique({
    where: { id: docId },
    select: { title: true, content: true },
  });
  if (!doc) throw new Error("文档不存在");

  const model = await resolveSemanticsModel();
  console.log(`model = ${model ? `${model.providerId}/${model.model}` : "null"}`);
  if (!model) throw new Error("没有可用模型");

  const provider = (await import("@/lib/extensions")).getProvider(model.providerId);
  if (!provider) throw new Error("provider 不存在");

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  const stream = await provider.streamChat({
    model: model.model,
    messages: buildSemanticsPrompt({ title: doc.title, content: doc.content }),
    temperature: 0.2,
    maxTokens: 400,
    signal: controller.signal,
  });
  let text = "";
  for await (const chunk of stream) {
    if (chunk.delta) text += chunk.delta;
  }
  clearTimeout(timer);

  console.log("---- 模型原文 ----");
  console.log(text);
  console.log("---- 解析结果 ----");
  console.log(JSON.stringify(parseSemanticsResponse(text)));
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
