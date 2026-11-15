/**
 * 上下文子系统体检：语义模型解析 + embedding 端点连通性 / 模型 / 维度。
 *
 *   pnpm ctx:check
 *
 * 起因（2026-11-15 两个实际故障，排查各花了冤枉时间）：
 *   1. 语义生成 no_model——模型明明配好了，是 Route bundle 里 Registry 没引导；
 *   2. embedding 404 "model not found"——模型文件在磁盘上，是运行中的 Ollama
 *      进程启动早于 OLLAMA_MODELS 环境变量（进程只在启动时读一次环境变量）。
 *
 * 两个故障的共性：**配置看着都对，运行时却静默走了降级路径**。这个脚本把
 * "配置 → 运行时真实状态"的差值直接打印出来，附上对症的修复命令。
 *
 * 说明：脚本要自己加载 .env / .env.local（tsx 不像 Next 自动读 env 文件），
 * 顺序模仿 Next 的优先级（.env.local 覆盖 .env）。
 */
import process from "node:process";

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 文件不存在就跳过 */
  }
}

/* --------------------------- 语义模型解析 --------------------------- */

function providerKeyStates(): Array<[string, boolean]> {
  return [
    ["CONTEXT_SEMANTICS_MODEL", Boolean(process.env.CONTEXT_SEMANTICS_MODEL)],
    ["OPENAI_API_KEY", Boolean(process.env.OPENAI_API_KEY)],
    ["ANTHROPIC_API_KEY", Boolean(process.env.ANTHROPIC_API_KEY)],
    ["GEMINI_API_KEY", Boolean(process.env.GEMINI_API_KEY ?? process.env.GOOGLE_API_KEY)],
    ["DEEPSEEK_API_KEY", Boolean(process.env.DEEPSEEK_API_KEY)],
    ["CUSTOM_OPENAI_API_KEY", Boolean(process.env.CUSTOM_OPENAI_API_KEY)],
  ];
}

function checkSemanticsModel(): boolean {
  console.log("[1] 语义模型解析（context.summary）");
  const explicit = process.env.CONTEXT_SEMANTICS_MODEL;
  if (explicit) {
    const ok = /^(.+)\/(.+)$/.test(explicit);
    console.log(`    CONTEXT_SEMANTICS_MODEL = ${explicit}${ok ? "（显式指定）" : "（格式应为 provider/model！）"}`);
  }
  const keys = providerKeyStates();
  for (const [name, set] of keys) {
    console.log(`    ${set ? "✓" : "·"} ${name}${set ? "" : " 未设置"}`);
  }
  const any = keys.some(([, set]) => set);
  if (!any) {
    console.log("    ✗ 没有任何可用来源——语义生成会静默跳过（no_model）。");
    console.log("      修复：在 .env.local 配 DEEPSEEK_API_KEY 等，或 CONTEXT_SEMANTICS_MODEL=provider/model。");
    return false;
  }
  console.log("    ✓ 至少一个来源可用（运行时真实解析见 /api/models 的 configured 字段）。");
  return true;
}

/* --------------------------- embedding 端点 --------------------------- */

async function checkEmbedding(): Promise<boolean> {
  console.log("\n[2] embedding 端点（P1 混合检索 / 相关文档）");
  const url = process.env.CUSTOM_OPENAI_EMBEDDING_URL;
  const model = process.env.CUSTOM_OPENAI_EMBEDDING_MODEL;
  const dim = process.env.CUSTOM_OPENAI_EMBEDDING_DIM;

  if (!url || !model) {
    console.log("    · 未配置 CUSTOM_OPENAI_EMBEDDING_URL/MODEL——检索退化为纯词法。");
    console.log("      若这是有意的选择，忽略本节。");
    return true;
  }
  console.log(`    URL   ${url}`);
  console.log(`    MODEL ${model}  DIM ${dim ?? "(未设)"}`);

  // 本机 Ollama 的经典坑：进程启动早于 OLLAMA_MODELS（或没设），服务看到空模型目录。
  const isLocalOllama = /localhost:11434|127\.0\.0\.1:11434/.test(url);
  if (isLocalOllama) {
    const ollamaModels = process.env.OLLAMA_MODELS;
    console.log(
      `    OLLAMA_MODELS ${ollamaModels ?? "未设置（本会话）"}${
        ollamaModels ? "（注意：运行中的服务只在启动时读取一次）" : ""
      }`,
    );
  }

  let ok = true;
  try {
    const list = await fetch(`${url.replace(/\/$/, "")}/models`, {
      signal: AbortSignal.timeout(5_000),
    });
    if (!list.ok) {
      console.log(`    ✗ /models ${list.status}——端点活着但拒绝请求。`);
      return false;
    }
    const data = (await list.json()) as { data?: Array<{ id?: string }> };
    const ids = (data.data ?? []).map((m) => m.id ?? "").filter(Boolean);
    if (ids.length === 0) {
      console.log("    ✗ 端点返回空模型列表——服务进程没看到模型目录。");
      console.log("      修复（Ollama）：重启服务，让它读到 OLLAMA_MODELS：");
      console.log('        Stop-Process -Name ollama -Force; Start-Process "ollama app"');
      return false;
    }
    if (!ids.includes(model)) {
      console.log(`    ✗ 配置的模型 "${model}" 不在端点列表里（实际：${ids.join(", ")}）。`);
      console.log("      修复：ollama pull " + model + "，或把 MODEL 改成列表里已有的。");
      ok = false;
    } else {
      console.log(`    ✓ 模型 ${model} 在端点列表中（共 ${ids.length} 个）。`);
    }

    // 维度校验：DIM 是部署期定死的，换模型不改 DIM = 全库向量作废。
    if (dim) {
      const probe = await fetch(`${url.replace(/\/$/, "")}/embeddings`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model, input: ["ping"] }),
        signal: AbortSignal.timeout(30_000),
      });
      if (!probe.ok) {
        console.log(`    ✗ /embeddings ${probe.status}——${(await probe.text()).slice(0, 120)}`);
        return false;
      }
      const out = (await probe.json()) as { data?: Array<{ embedding?: number[] }> };
      const real = out.data?.[0]?.embedding?.length ?? 0;
      if (real === Number(dim)) {
        console.log(`    ✓ 维度匹配（配置 ${dim} = 端点 ${real}）。`);
      } else {
        console.log(`    ✗ 维度不匹配：配置 DIM=${dim}，端点回了 ${real}。`);
        console.log("      修复：改 DIM 后跑 pnpm tsx scripts/backfill-doc-chunks.ts 全量重嵌。");
        ok = false;
      }
    }
  } catch (e) {
    console.log(`    ✗ 连不上 embedding 端点：${(e as Error).message.split("\n")[0]}`);
    console.log("      先确认服务在跑：本机 Ollama 托盘图标 / curl " + url);
    return false;
  }
  return ok;
}

async function main(): Promise<void> {
  const a = checkSemanticsModel();
  const b = await checkEmbedding();
  console.log("");
  if (a && b) {
    console.log("体检通过：语义模型与 embedding 都在真实可用状态。");
  } else {
    console.log("体检发现问题——按上面的修复命令处理后重跑。");
    process.exitCode = 1;
  }
}

void main();
