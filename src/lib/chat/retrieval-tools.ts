import { registerTool } from "@/lib/extensions/registry";
import type { ToolExecContext, ToolResult, ToolSpec } from "@/lib/extensions/types";
import { MCP_TOOLS, type McpToolDef, type McpToolOutput } from "@/lib/mcp/tools";

/**
 * 对话侧只读检索工具（docs/05-对话与Agent/对话检索工具方案.md §4.1–4.2）。
 *
 * 只做三件事：选子集、把 MCP handler 包成 ToolSpec、透传身份与结果。
 * **不在这里写任何检索 SQL**——实现全部复用 `src/lib/mcp/tools.ts`，
 * 避免对话 / MCP / Agent 三套口径分叉（方案 D2）。
 *
 * 身份只认 `ctx.ownerId`（服务端会话），模型参数里没有身份字段；
 * 草稿排除与可见性谓词由 MCP handler 自己带（方案 §二 硬不变量）。
 */

/** 对话开放的三件只读工具（P0，方案 D1）。 */
export const RETRIEVAL_TOOL_NAMES = ["search_docs", "read_doc", "list_topics"] as const;
export type RetrievalToolName = (typeof RETRIEVAL_TOOL_NAMES)[number];

const RETRIEVAL_SET: ReadonlySet<string> = new Set(RETRIEVAL_TOOL_NAMES);

/** 单轮最多执行几次检索（方案 D7）。 */
export const RETRIEVAL_MAX_CALLS = 6;
/** 单轮检索结果累计字符上限（方案 D7）。 */
export const RETRIEVAL_MAX_CHARS = 48_000;

export function isRetrievalTool(name: string): name is RetrievalToolName {
  return RETRIEVAL_SET.has(name);
}

/**
 * 对话场景的描述（不复用 MCP 原文）：MCP 的说明围绕"外部客户端怎么按序查"，
 * 放进对话工具清单只会增加噪声。这里压到一两句，长规则交给系统提示词。
 */
const CHAT_DESCRIPTIONS: Record<RetrievalToolName, string> = {
  search_docs:
    "检索用户可见的文档（词法 + 语义混合），返回 docId / 标题 / 摘要 / 命中片段。" +
    "用户问到自己库里的内容或需要出处时使用；主题类问题优先 list_topics。" +
    "支持 scope=topic 只看主题页，folderId / updatedAfter 限定范围，offset 翻页。",
  read_doc:
    "读一篇文档。默认 mode=summary 给摘要与标题结构；确有需要再 mode=full 读正文" +
    "（单次最多 20000 字符，可带 offset 续读）。草稿与无权文档按不存在处理。",
  list_topics:
    "列出用户已编译的主题页 / 索引页（最近更新在前，支持 offset / limit 翻页）。" +
    "回答领域性问题前先看这里，再用 search_docs 找长尾细节。",
};

/** 从 MCP 清单里按名字取定义；缺失属于开发期错配，直接抛出。 */
function mcpDef(name: RetrievalToolName): McpToolDef {
  const found = MCP_TOOLS.find((def) => def.name === name);
  if (!found) throw new Error(`MCP 工具缺失：${name}`);
  return found;
}

/**
 * 聊天侧的参数归一：`read_doc` 未指定 mode 时默认 summary（方案 D3）。
 *
 * 放在调用 handler 之前——MCP schema 自己的默认值是 outline，
 * 若先交给 schema 解析就再也分不清"模型没传"和"模型要 outline"。
 */
export function normalizeRetrievalArgs(
  name: RetrievalToolName,
  args: unknown,
): Record<string, unknown> {
  const raw =
    args && typeof args === "object" ? (args as Record<string, unknown>) : {};
  if (name !== "read_doc") return raw;
  return { ...raw, mode: raw.mode ?? "summary" };
}

/**
 * 工具结果 → 宿主可读的 meta（状态帧与观测用，不参与模型阅读）。
 *
 * docs 是"这次调用拿到几篇文档"：search 看 results、list_topics 看 topics、
 * read_doc 成功即 1。失败 / 空结果都记 empty，供 `context_found docs=0` 收尾。
 */
export function retrievalMeta(
  name: RetrievalToolName,
  output: McpToolOutput,
): Record<string, unknown> {
  const data = output.data ?? {};
  if (name === "search_docs") {
    const results = Array.isArray(data.results) ? data.results : [];
    return { ...hitsMeta(results), total: data.total };
  }
  if (name === "list_topics") {
    const topics = Array.isArray(data.topics) ? data.topics : [];
    return hitsMeta(topics);
  }
  const docId = typeof data.docId === "string" ? data.docId : "";
  const ok = output.outcome === "ok" && Boolean(docId);
  return { docs: ok ? 1 : 0, empty: !ok, docIds: ok ? [docId] : [] };
}

function hitsMeta(rows: unknown[]): {
  docs: number;
  empty: boolean;
  docIds: string[];
} {
  const docIds = rows
    .map((row) =>
      row && typeof row === "object" && typeof (row as { docId?: unknown }).docId === "string"
        ? (row as { docId: string }).docId
        : "",
    )
    .filter(Boolean);
  return { docs: rows.length, empty: rows.length === 0, docIds };
}

/** 把三个 MCP 定义包成聊天工具；导出供注册与契约测试共用同一份构造逻辑。 */
export function buildRetrievalToolSpecs(): ToolSpec[] {
  return RETRIEVAL_TOOL_NAMES.map((name) => {
    const def = mcpDef(name);
    return {
      name,
      description: CHAT_DESCRIPTIONS[name],
      parameters: def.schema,
      execute: async (args: unknown, ctx?: ToolExecContext): Promise<ToolResult> => {
        if (!ctx?.ownerId) {
          return {
            text: "当前环境无法检索文档（缺少用户身份）。请不要再次调用，直接告诉用户暂时不可用。",
            meta: { docs: 0, empty: true, docIds: [] },
          };
        }
        const output = await def.execute(
          ctx.ownerId,
          normalizeRetrievalArgs(name, args),
        );
        return { text: output.text, meta: retrievalMeta(name, output) };
      },
    };
  });
}

/* --------------------------- 单轮预算与去重 --------------------------- */

export type RetrievalGate =
  | { kind: "ok" }
  | { kind: "cached"; result: ToolResult }
  | { kind: "over_budget"; text: string };

/**
 * 单轮检索预算（方案 D7）。
 *
 * 三道护栏按成本从低到高：同参去重 → 调用次数 → 结果字符数。
 * 触顶不抛错，而是回传一句"基于已有信息收尾"——工具消息照常回给模型，
 * 让它自己收敛，而不是把整轮对话打断（D10）。
 */
export class RetrievalTurnBudget {
  private calls = 0;
  private chars = 0;
  private readonly cache = new Map<string, ToolResult>();

  constructor(
    private readonly maxCalls = RETRIEVAL_MAX_CALLS,
    private readonly maxChars = RETRIEVAL_MAX_CHARS,
  ) {}

  /** 执行前调用：判断能不能跑、要不要直接复用上次结果。 */
  gate(name: RetrievalToolName, args: unknown): RetrievalGate {
    const key = budgetKey(name, args);
    const cached = this.cache.get(key);
    if (cached) return { kind: "cached", result: cached };

    if (this.calls >= this.maxCalls) {
      return {
        kind: "over_budget",
        text:
          `本轮检索次数已用完（${this.maxCalls} 次）。` +
          "请基于已有结果收尾，或告诉用户需要缩小范围后重试。不要再次调用检索工具。",
      };
    }
    if (this.chars >= this.maxChars) {
      return {
        kind: "over_budget",
        text:
          `本轮检索结果已接近长度上限（${this.maxChars} 字符）。` +
          "请基于已读到的内容回答，不要再调用检索工具。",
      };
    }
    return { kind: "ok" };
  }

  /** 执行后调用：记账并缓存，供后续同参调用直接复用。 */
  record(name: RetrievalToolName, args: unknown, result: ToolResult): void {
    if (!("text" in result)) return;
    this.calls += 1;
    this.chars += result.text.length;
    this.cache.set(budgetKey(name, args), result);
  }
}

/** 同参判定用稳定序列化：模型偶尔会换键顺序，不能因此绕过去重。 */
function budgetKey(name: RetrievalToolName, args: unknown): string {
  return `${name}:${stableStringify(args)}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.keys(value as Record<string, unknown>)
      .sort()
      .map(
        (key) =>
          `${JSON.stringify(key)}:${stableStringify((value as Record<string, unknown>)[key])}`,
      );
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

/* ------------------------------- 注册 ------------------------------- */

let registered = false;

/**
 * 服务端入口调用（幂等：Registry 同名重复注册会有覆盖告警，这里挡掉）。
 * 只在 /api/chat 这类服务端入口显式注册，避免 prisma 进客户端 bundle。
 */
export function registerRetrievalTools(): void {
  if (registered) return;
  registered = true;
  for (const spec of buildRetrievalToolSpecs()) registerTool(spec);
}
