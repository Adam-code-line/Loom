/**
 * 原始 SSE 探针（一次性排查工具）：绕过适配器直接打 DeepSeek 流式接口，
 * 打印前若干帧原文——定位"适配器收到空流"是上游形状问题还是别的问题。
 * 用法：npx tsx scripts/probe-raw-sse.ts <模型id> <max_tokens>
 */
async function main() {
  const key = process.env.DEEPSEEK_API_KEY;
  const base = process.env.DEEPSEEK_BASE_URL || "https://api.deepseek.com";
  if (!key) throw new Error("没有 DEEPSEEK_API_KEY");

  const res = await fetch(`${base.replace(/\/$/, "")}/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: process.argv[2] ?? "deepseek-v4-pro",
      messages: [
        { role: "system", content: "输出 JSON（不要围栏）：{\"summary\":\"一句话\"}" },
        { role: "user", content: "标题：测试\n正文：这是一份关于测试的文档。" },
      ],
      temperature: 0.2,
      max_tokens: Number(process.argv[3] ?? 2048),
      stream: true,
    }),
  });
  console.log("HTTP", res.status);
  if (!res.ok || !res.body) {
    console.log(await res.text().catch(() => ""));
    process.exit(1);
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let frames = 0;
  while (frames < 15) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    const parts = buf.split("\n\n");
    buf = parts.pop() ?? "";
    for (const frame of parts) {
      if (!frame.trim()) continue;
      frames += 1;
      console.log(`---- 帧 ${frames} ----`);
      console.log(frame.slice(0, 300));
      if (frames >= 15) {
        await reader.cancel();
        break;
      }
    }
  }
  if (frames === 0) console.log("（0 帧——上游没吐任何 SSE）");
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
