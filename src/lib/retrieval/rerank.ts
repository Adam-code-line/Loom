import type { ChatMessage } from "@/lib/extensions/types";
import { completeText, resolveDefaultModel } from "@/lib/llm/oneshot";
import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

import { RERANK_CANDIDATES, RERANK_TOP } from "./limits";

/**
 * 重排（A2）：融合序之后的一次 LLM 二次判断——"这几篇真的相关吗"。
 *
 * 位置（方案 §六 R1）：`recall.fuseRanks` 之后、分页之前。只对前
 * `RERANK_CANDIDATES` 条候选打分，取前 `RERANK_TOP` 条置顶，其余保持原
 * 相对顺序——**不改变结果全集**，所以分页 / total 语义不受影响。
 *
 * 为什么用 LLM 打分而不是交叉编码器（方案 §九-2 已拍板）：零新依赖、可关、
 * 效果能用 `pnpm eval:retrieval` 量化；重排只是锦上添花，不能成为检索链的
 * 硬依赖——没有模型配置时**静默跳过并留痕**（`retrieval.rerank` 事件）。
 *
 * 开关只有一个：环境变量 `LOOM_RERANK`（默认关）。默认关的承诺是"行为完全
 * 不变"，所以 `recall` 只在开关打开时才加载候选元数据、发模型调用。
 */

/** 视觉上可判断的环境变量真值集合；"0 / false / off" 与未配置都等于关。 */
const TRUTHY = new Set(["1", "true", "on", "yes"]);

export function rerankEnabled(): boolean {
  const raw = process.env.LOOM_RERANK?.trim().toLowerCase();
  return raw ? TRUTHY.has(raw) : false;
}

/**
 * 重排模型：**必须显式配置** `RETRIEVAL_RERANK_MODEL`（"providerId/modelId"）。
 *
 * 为什么不走 `resolveDefaultModel` 的"取第一个可用模型"兜底：重排每轮检索多一次
 * 调用，思考型旗舰模型在 12 条候选上实测要 40s+（且把预算耗在 reasoning 上），
 * 放进对话请求路径就是灾难。要开重排，请显式点名一个快模型（如 flash 档）；
 * 没配就跳过——**可预测地不做事，好过悄悄把延迟拉到几十秒**。
 */
export function rerankModelConfigured(): boolean {
  return Boolean(process.env.RETRIEVAL_RERANK_MODEL?.trim());
}

/** 重排候选的展示材料：标题 + 摘要足够判断"这篇讲的是不是这个问题"。 */
export interface RerankCandidate {
  id: string;
  title: string;
  summary: string;
}

/** 摘要进提示词前的截断：候选多，长摘要会把提示词撑大且不增加判断力。 */
const SUMMARY_CHARS = 120;

/**
 * 构造一次重排调用。纯函数（verify 直测提示词形状），不发请求。
 *
 * 让模型输出**编号数组**而不是逐条分数：数组好解析、坏输出好识别，
 * 也不依赖模型对"0.73 到底算不算相关"的分数校准。
 */
export function buildRerankMessages(query: string, candidates: RerankCandidate[]): ChatMessage[] {
  const lines = candidates.map((candidate, index) => {
    const summary = candidate.summary.replace(/\s+/g, " ").trim().slice(0, SUMMARY_CHARS);
    return `${index + 1}. 《${candidate.title}》${summary ? `：${summary}` : ""}`;
  });
  const take = Math.min(RERANK_TOP, candidates.length);
  return [
    {
      role: "system",
      content:
        "你是检索结果重排器。判断候选文档是否真的能回答用户的问题（不是只含相同词）。" +
        "只输出 JSON 数组，不要解释、不要 Markdown。",
    },
    {
      role: "user",
      content:
        `问题：${query}\n\n候选文档：\n${lines.join("\n")}\n\n` +
        `按相关度从高到低输出最相关的前 ${take} 个编号，格式如 [3,1,2]。` +
        `不相关的候选不要输出；只输出数组。`,
    },
  ];
}

/**
 * 解析模型输出的编号数组。坏输出返回 null（调用方回退原序并留痕）：
 * 常见坏法有代码围栏、解释文字、越界编号、重复编号、空数组。
 */
export function parseRerankOrder(raw: string, size: number): number[] | null {
  const text = raw.replace(/```[a-zA-Z]*/g, "").replace(/```/g, "");
  const match = text.match(/\[[\d\s,]*\]/);
  if (!match) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(match[0]);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const order: number[] = [];
  for (const value of parsed) {
    if (typeof value !== "number" || !Number.isInteger(value)) return null;
    if (value < 1 || value > size) return null;
    if (!order.includes(value)) order.push(value);
  }
  return order.length > 0 ? order : null;
}

/**
 * 把模型给出的编号顺序落到候选窗口上：被点名的前 `keep` 条按模型顺序置顶，
 * 其余候选保持原相对顺序。**不增不减**——返回数组与入参等长。
 */
export function reorderCandidates(candidates: string[], order: number[], keep: number): string[] {
  const picked: string[] = [];
  for (const value of order) {
    const id = candidates[value - 1];
    if (!id || picked.includes(id)) continue;
    picked.push(id);
    if (picked.length >= Math.max(0, keep)) break;
  }
  const rest = candidates.filter((id) => !picked.includes(id));
  return [...picked, ...rest];
}

/**
 * 一次重排（IO 入口）：候选窗口 → 标题/摘要 → 模型 → 新顺序。
 *
 * 任何一步失败都返回原顺序——重排是增强项，不允许它把检索变成 500。
 * 事件只记结构（候选数 / 采纳数 / 耗时 / 失败原因），不记标题与正文（§5.9）。
 */
export async function rerankDocumentIds(query: string, ids: string[]): Promise<string[]> {
  const pool = ids.slice(0, RERANK_CANDIDATES);
  if (!rerankEnabled() || pool.length <= 1) return ids;

  const startedAt = Date.now();
  try {
    const rows = await prisma.document.findMany({
      where: { id: { in: pool } },
      select: { id: true, title: true, summary: true },
    });
    const byId = new Map(rows.map((row) => [row.id, row]));
    // 与 pool 对齐（缺行按空标题处理）：模型编号是"候选序号"，错位一次就全错。
    const candidates: RerankCandidate[] = pool.map((id) => ({
      id,
      title: byId.get(id)?.title ?? "",
      summary: byId.get(id)?.summary ?? "",
    }));

    const model = rerankModelConfigured()
      ? await resolveDefaultModel("RETRIEVAL_RERANK_MODEL")
      : null;
    if (!model) {
      logEvent("retrieval.rerank", {
        outcome: "skipped",
        reason: "no_model",
        candidates: candidates.length,
      });
      return ids;
    }

    const raw = await completeText(model, buildRerankMessages(query, candidates), {
      temperature: 0,
      // 重排要的是"快模型 + 短输出"：思考型模型会把预算耗在 reasoning 上并拖到超时，
      // 所以模型由 RETRIEVAL_RERANK_MODEL 显式指定（见 rerankModelConfigured 注释）。
      maxTokens: 600,
      timeoutMs: 10_000,
    });
    const order = parseRerankOrder(raw, candidates.length);
    const ms = Date.now() - startedAt;
    if (!order) {
      logEvent(
        "retrieval.rerank",
        {
          outcome: "fallback",
          reason: raw.trim() ? "unparsable" : "empty_output",
          candidates: candidates.length,
          ms,
        },
        "warn",
      );
      return ids;
    }

    const head = reorderCandidates(pool, order, RERANK_TOP);
    logEvent("retrieval.rerank", {
      outcome: "applied",
      candidates: candidates.length,
      kept: Math.min(RERANK_TOP, order.length),
      ms,
    });
    return [...head, ...ids.slice(pool.length)];
  } catch (e) {
    logEvent(
      "retrieval.rerank",
      {
        outcome: "fallback",
        reason: (e as Error).message.slice(0, 160),
        candidates: pool.length,
        ms: Date.now() - startedAt,
      },
      "warn",
    );
    return ids;
  }
}
