/**
 * Embedding 客户端（docs/03-文档系统与协作/上下文系统设计.md §4.2）。
 *
 * OpenAI 兼容 `/v1/embeddings` 协议是行业事实标准：Ollama、硅基流动、
 * CloudBase AI、vLLM 全都兼容——自写 fetch（约几十行），**不引 SDK**
 * （与 `auth.ts` 直 fetch Resend 同一模式）。
 *
 * 三个环境变量（缺一不可，没配 = embedding 功能整体关闭、静默降级）：
 *   CUSTOM_OPENAI_EMBEDDING_URL   例 http://localhost:11434/v1（Ollama）
 *   CUSTOM_OPENAI_EMBEDDING_MODEL 例 bge-m3
 *   CUSTOM_OPENAI_EMBEDDING_DIM   例 1024（部署期定死；换模型 = 全量重算）
 *   CUSTOM_OPENAI_EMBEDDING_KEY   可选（云端服务要，Ollama 不要）
 *
 * 纪律（§4.2）：**DIM 是部署期承诺**——这里对每个响应做维度校验，
 * 不匹配直接抛错而不是写进库里，防"换模型没改配置"悄悄写坏向量。
 */

const BATCH_SIZE = 32;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 2;

export interface EmbeddingConfig {
  url: string;
  model: string;
  dim: number;
  key?: string;
}

export class EmbeddingError extends Error {
  constructor(
    message: string,
    /** 事件里用的短原因码：no_config / bad_dim / http / timeout / empty。 */
    readonly code: string,
  ) {
    super(message);
    this.name = "EmbeddingError";
  }
}

export function embeddingConfig(): EmbeddingConfig | null {
  const url = process.env.CUSTOM_OPENAI_EMBEDDING_URL?.trim();
  const model = process.env.CUSTOM_OPENAI_EMBEDDING_MODEL?.trim();
  if (!url || !model) return null;
  const dim = Number(process.env.CUSTOM_OPENAI_EMBEDDING_DIM?.trim() || 1024);
  if (!Number.isFinite(dim) || dim <= 0 || !Number.isInteger(dim)) {
    throw new EmbeddingError(`CUSTOM_OPENAI_EMBEDDING_DIM 必须是正整数，现在是 "${process.env.CUSTOM_OPENAI_EMBEDDING_DIM}"`, "no_config");
  }
  return { url: url.replace(/\/+$/, ""), model, dim, key: process.env.CUSTOM_OPENAI_EMBEDDING_KEY?.trim() || undefined };
}

/** 功能是否可用（调用方据此静默降级，不抛错）。 */
export function embeddingAvailable(): boolean {
  return Boolean(process.env.CUSTOM_OPENAI_EMBEDDING_URL?.trim() && process.env.CUSTOM_OPENAI_EMBEDDING_MODEL?.trim());
}

export function embeddingDim(): number {
  return embeddingConfig()?.dim ?? 0;
}

interface EmbeddingsResponse {
  data?: Array<{ embedding?: number[]; index?: number }>;
}

async function callOnce(config: EmbeddingConfig, texts: string[]): Promise<number[][]> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(`${config.url}/embeddings`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(config.key ? { authorization: `Bearer ${config.key}` } : {}),
      },
      body: JSON.stringify({ model: config.model, input: texts }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new EmbeddingError(`embedding 端点 ${res.status}：${body.slice(0, 200)}`, "http");
    }
    const json = (await res.json()) as EmbeddingsResponse;
    const vectors = (json.data ?? []).map((d) => d.embedding ?? []);
    if (vectors.length !== texts.length || vectors.some((v) => v.length === 0)) {
      throw new EmbeddingError(`embedding 端点返回数量不匹配：要 ${texts.length} 个，回了 ${vectors.length} 个`, "empty");
    }
    for (const vector of vectors) {
      if (vector.length !== config.dim) {
        throw new EmbeddingError(
          `向量维度不匹配：配置 DIM=${config.dim}，端点回了 ${vector.length}（模型换了没改配置？）`,
          "bad_dim",
        );
      }
    }
    return vectors;
  } catch (e) {
    if (e instanceof EmbeddingError) throw e;
    if (e instanceof Error && e.name === "AbortError") {
      throw new EmbeddingError(`embedding 请求超时（${REQUEST_TIMEOUT_MS}ms）`, "timeout");
    }
    throw new EmbeddingError(e instanceof Error ? e.message : String(e), "http");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 批量嵌入。一批 32 条（回填脚本与增量嵌入共用），失败重试 2 次、间隔指数退避
 * ——embedding 幂等（同文本同向量），重试无副作用。
 */
export async function embedTexts(texts: string[]): Promise<number[][]> {
  const config = embeddingConfig();
  if (!config) throw new EmbeddingError("embedding 未配置（CUSTOM_OPENAI_EMBEDDING_URL / MODEL）", "no_config");
  if (texts.length === 0) return [];

  const out: number[][] = [];
  for (let start = 0; start < texts.length; start += BATCH_SIZE) {
    const batch = texts.slice(start, start + BATCH_SIZE);
    let lastError: EmbeddingError | null = null;
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      try {
        out.push(...(await callOnce(config, batch)));
        lastError = null;
        break;
      } catch (e) {
        lastError = e instanceof EmbeddingError ? e : new EmbeddingError(String(e), "http");
        if (attempt < MAX_RETRIES) {
          await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
        }
      }
    }
    if (lastError) throw lastError;
  }
  return out;
}

/** 单条嵌入（查询侧 / 代表向量用）。 */
export async function embedText(text: string): Promise<number[]> {
  const [vector] = await embedTexts([text]);
  return vector;
}

/** 向量 → pgvector 字面量：'[0.1,0.2,...]'（$queryRaw 传参后 ::vector）。 */
export function toVectorLiteral(vector: number[]): string {
  return `[${vector.join(",")}]`;
}

/** 余弦相似度（进程内降级路与相关文档推荐共用）。 */
export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length !== b.length || a.length === 0) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  if (normA === 0 || normB === 0) return 0;
  return dot / (Math.sqrt(normA) * Math.sqrt(normB));
}

export function parseVectorJson(raw: string | null | undefined): number[] | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    return parsed.every((n) => typeof n === "number") ? (parsed as number[]) : null;
  } catch {
    return null;
  }
}
