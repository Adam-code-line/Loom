/**
 * 文档语义字段的生成（docs/03-文档系统与协作/上下文系统设计.md §3.2，P0）。
 *
 * 职责：给 Document 生成 `summary` / `tags`（自动采用）/ `docKind`。
 * 设计要点（全部有回归守着，见 verify/doc-semantics.test.ts）：
 *
 *   - **哈希判据**：记下生成时的 content 哈希（`semanticsHash`），没变不重生成——
 *     一次长编辑会触发几十次 PATCH，不能每次都烧一次 LLM 调用；
 *   - **人工优先**：摘要 / 类型被人工改过（`*Manual` = true）就永久停止自动覆盖；
 *     标签不同——AI 标签直接并入有效 `tags`，人删过的进拒绝名单
 *     （docs/03-文档系统与协作/文档标签自动采用与主题编译联动方案.md §3）；
 *   - **过期丢弃**：生成完成时重读哈希与 manual 标记，内容已变 / 字段已被手改
 *     的部分直接丢弃——永远只让最新版本落库（§3.3 的并发覆盖问题）；
 *   - **静默**：失败打 `context.summary` 事件、不抛错——摘要空着不比报错更糟；
 *   - **searchText 一起算**：标签与摘要都是派生数据，落库时重算检索列（写入点规矩）。
 *
 * 模型选择：`CONTEXT_SEMANTICS_MODEL`（"providerId/modelId"）显式指定；
 * 没配就取第一个可用的 provider 的第一个模型。都没有 → 静默跳过。
 */
import { z } from "zod";

import { prisma } from "@/lib/db";
import { updateDocumentDerived } from "@/lib/documents/derived-write";
import { mergeAdoptedTags, parseTags } from "@/lib/documents/tags";
import { applyAdoptedTags } from "@/lib/documents/tags-write";
import { getProvider, listProviders } from "@/lib/extensions";
import { ensureExtensions } from "@/lib/extensions/loader";
import { logEvent } from "@/lib/observability";
import { buildSearchText } from "@/lib/search/tokenize";
import type { SemanticsStatus } from "@/lib/documents/types";
import type { ChatMessage, ChatOptions } from "@/lib/extensions/types";
import { stripInlineImages } from "@/lib/documents/images";
import { notifyMembership } from "@/lib/agent/compile-signal";
import { ingestDocument } from "./ingest";
import { contentHash } from "@/lib/wiki/content-hash";

/**
 * content 哈希：sha1 前 16 位。算法挪到了 lib/wiki/content-hash.ts（P2 体检
 * 也要用同一个判据，纯函数不该为它拖进本模块的依赖链），这里保留原名转发——
 * 既有调用点与回归不动。
 */
export function hashContent(content: string): string {
  return contentHash(content);
}

/**
 * docKind 的合法取值由 `@/lib/documents/taxonomy` 统一定义。
 * index / synthesis / brief 是流程设定的专门类型，语义生成永远不会自动产出。
 */
import { AUTO_DOC_KINDS, DOC_KINDS } from "@/lib/documents/taxonomy";

export type { DocKind } from "@/lib/documents/taxonomy";

/**
 * 后台语义生成是否可以改写 docKind。
 *
 * 人工接管的字段不动；已经是"流程设定的专门类型"（index / synthesis / brief）
 * 也不动——它们不在 AUTO_DOC_KINDS 里，让 AI 改写只会把 brief 变成 note/analysis，
 * 下游（今日页判定、图谱、MCP）就再也认不出这份文档。
 */
export function shouldAdoptAiDocKind(current: string, manual: boolean): boolean {
  if (manual) return false;
  if (!current) return true;
  return (AUTO_DOC_KINDS as readonly string[]).includes(current);
}

const SemanticsSchema = z.object({
  summary: z.string().max(300),
  tags: z.array(z.string().min(1).max(24)).max(8),
  docKind: z.enum(AUTO_DOC_KINDS),
});
export type SemanticsResult = z.infer<typeof SemanticsSchema>;

/**
 * 一次生成尝试的结局（runSemantics 的返回值，映射到落库状态见 statusForOutcome）。
 * UI 靠对应的 semanticsStatus 区分"没生成 / 正在生成 / 失败"。
 */
export type SemanticsOutcome =
  | "ok"
  | "hash_unchanged"
  | "inbox"
  | "no_model"
  | "invalid_output"
  | "error"
  | "stale";

/** 结局 → 落库状态（纯函数，有回归断言）。 */
export function statusForOutcome(outcome: SemanticsOutcome): SemanticsStatus {
  switch (outcome) {
    case "ok":
    case "hash_unchanged": // 语义字段已在（哈希判据），视为完成而不是失败
      return "ok";
    case "inbox": // 草稿不适用：清掉排程时乐观写的 queued
      return "";
    case "stale": // 生成期间内容又变了：那次 PATCH 已排下一场，保持"排队中"
      return "queued";
    default: // no_model / invalid_output / error：失败要可见，面板给重试入口
      return "failed";
  }
}

/** 只写状态列的轻量更新（不动 searchText——状态不是派生数据）。文档可能刚被删：写不进就静默。 */
async function setSemanticsStatus(docId: string, status: SemanticsStatus): Promise<void> {
  try {
    // 走派生写通道：后台状态不推进 updatedAt（否则乐观锁失配，用户每次保存都 409）。
    await updateDocumentDerived(docId, { semanticsStatus: status });
  } catch {
    logEvent("context.summary", { outcome: "error", reason: "status_write_failed", docId: docId.slice(0, 8) }, "warn");
  }
}

/** 生成输入正文截断：超过这个长度的尾部对"1~3 句摘要"没有信息增益。 */
const MAX_CONTENT_CHARS = 4_000;

export function buildSemanticsPrompt(input: {
  title: string;
  content: string;
}): ChatMessage[] {
  // 内联附图的 base64 不是正文：先剥掉再截断，否则一张图就能把 4000 字
  // 预算吃光，模型看到的会是一串 base64 而不是文档内容。
  const plain = stripInlineImages(input.content);
  const content =
    plain.length > MAX_CONTENT_CHARS
      ? `${plain.slice(0, MAX_CONTENT_CHARS)}\n…（后文截断）`
      : plain;
  return [
    {
      role: "system",
      content:
        "你是文档归档助手。阅读用户的文档，输出 JSON（不要围栏、不要解释）：\n" +
        '{"summary":"1~3 句中文摘要：这份文档是什么、结论是什么","tags":["2~5个中文小写标签"],"docKind":"note|plan|analysis|reference|session"}\n' +
        "docKind 判据：note=随手记/会议记录，plan=计划/待办，analysis=分析结论，reference=参考资料，session=会话整理。",
    },
    {
      role: "user",
      content: `标题：${input.title}\n\n正文：\n${content}`,
    },
  ];
}

/**
 * 解析模型输出：剥掉围栏（模型常无视"不要围栏"）→ JSON.parse → Zod 校验。
 * 任何一步失败都返回 null——**解析失败是预期内的静默路径**（§3.2），打事件不抛错。
 */
export function parseSemanticsResponse(text: string): SemanticsResult | null {
  const stripped = text
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "")
    .trim();
  let raw: unknown;
  try {
    raw = JSON.parse(stripped);
  } catch {
    return null;
  }
  const parsed = SemanticsSchema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

/* --------------------------- 模型选择 --------------------------- */

interface ResolvedModel {
  providerId: string;
  model: string;
}

/**
 * `CONTEXT_SEMANTICS_MODEL`（"providerId/modelId"）优先；
 * 否则第一个 isAvailable() 且有模型的 provider 的第一个模型（注册顺序即 §providers/index 的顺序）。
 * 一个可用模型都没有（如全没配 Key）→ null，调用方静默跳过。
 */
export async function resolveSemanticsModel(): Promise<ResolvedModel | null> {
  // Registry 必须在本 bundle 里确定就绪：instrumentation 的模块实例与 Route
  // Handler 不共享内存（见 loader.ts 顶注），而语义生成被 /api/documents 的
  // POST/PATCH、/semantics 等多个入口调用——在唯一读 Registry 的函数里确保
  // 一次（幂等），比在每条路由里各写一遍可靠。缺了这步的现象：模型明明配好
  // 了（/api/models 显示 configured），语义生成却报 no_model。
  ensureExtensions();
  const explicit = process.env.CONTEXT_SEMANTICS_MODEL;
  if (explicit) {
    const [providerId, ...rest] = explicit.split("/");
    const model = rest.join("/");
    if (providerId && model && getProvider(providerId)) {
      return { providerId, model };
    }
  }
  for (const provider of listProviders()) {
    if (!provider.isConfigured?.()) continue;
    const models = await provider.listModels();
    if (models.length > 0) return { providerId: provider.id, model: models[0].id };
  }
  return null;
}

/** 一次流式补全拼成全文（provider 接口只有 streamChat，见 types.ts ChatOptions）。 */
async function complete(model: ResolvedModel, messages: ChatMessage[]): Promise<string> {
  const provider = getProvider(model.providerId);
  if (!provider) throw new Error(`provider 不存在：${model.providerId}`);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 60_000);
  try {
    const stream = await provider.streamChat({
      model: model.model,
      messages,
      temperature: 0.2,
      // 注意：思考型模型（如 DeepSeek V4 系列，默认开思考）的思考 token 也计入
      // 输出预算——预算太小会出现"全文为空"（思考耗尽预算，答案没生成），
      // 表现为 invalid_output。JSON 答案本身很小，给思考留足余量即可。
      maxTokens: 2048,
      signal: controller.signal,
    } satisfies ChatOptions);
    let text = "";
    for await (const chunk of stream) {
      if (chunk.delta) text += chunk.delta;
    }
    return text;
  } finally {
    clearTimeout(timer);
  }
}

/* --------------------------- 主流程 --------------------------- */

/**
 * 对一份文档跑一次语义生成，并把结局落到 semanticsStatus（UI 的"正在生成 /
 * 失败"提示据此而来）。返回 true 表示真的跑了一次生成并落库；false = 跳过 / 失败。
 */
export async function runSemantics(docId: string): Promise<boolean> {
  const outcome = await runSemanticsOutcome(docId);
  // 成功路径已在落库时一并写 ok；这里只为其余结局补写终态（含排队中/失败/清空）。
  if (outcome !== "ok") {
    await setSemanticsStatus(docId, statusForOutcome(outcome));
  }
  return outcome === "ok";
}

async function runSemanticsOutcome(docId: string): Promise<SemanticsOutcome> {
  const row = await prismaRow(docId);
  if (!row) return "inbox"; // 文档刚被删：状态列已无处可写，当草稿处理即可
  // Inbox 草稿不生成（§3.2：没定稿的东西不值得花一次调用）。
  if (row.inbox) return "inbox";

  const hash = hashContent(row.content);
  if (row.semanticsHash === hash) {
    logEvent("context.summary", { outcome: "skipped", reason: "hash_unchanged" });
    return "hash_unchanged";
  }

  const model = await resolveSemanticsModel();
  if (!model) {
    logEvent("context.summary", { outcome: "no_model" });
    return "no_model";
  }

  let parsed: SemanticsResult | null;
  try {
    const text = await complete(model, buildSemanticsPrompt({ title: row.title, content: row.content }));
    parsed = parseSemanticsResponse(text);
  } catch (e) {
    logEvent("context.summary", {
      outcome: "error",
      reason: (e as Error).message.slice(0, 120),
      provider: model.providerId,
      model: model.model,
    });
    return "error";
  }
  if (!parsed) {
    logEvent("context.summary", {
      outcome: "invalid_output",
      provider: model.providerId,
      model: model.model,
    });
    return "invalid_output";
  }

  /**
   * 过期丢弃（§3.3 并发覆盖）：生成期间内容又变了 → 丢弃；
   * 生成期间用户把某字段改成了人工 → 只写没被人工接管的字段。
   */
  const fresh = await prismaRow(docId);
  if (!fresh || hashContent(fresh.content) !== hash) {
    logEvent("context.summary", { outcome: "stale" });
    return "stale";
  }

  const data: Record<string, string> = { semanticsHash: hash, semanticsStatus: "ok" };
  const nextSummary = fresh.summaryManual ? fresh.summary : parsed.summary;
  if (!fresh.summaryManual) data.summary = nextSummary;
  // 标签自动采用（P2）：只增不删 + 跳过拒绝名单。写通道是 raw UPDATE
  // （`applyAdoptedTags`），不动 `updatedAt`——否则编辑器乐观锁 409；
  // 检索列在同一条 UPDATE 里按合并后的标签重算，这里不再重复写。
  const addedTags = await adoptSuggestedTags(docId, parsed.tags, nextSummary, fresh);
  if (shouldAdoptAiDocKind(fresh.docKind, fresh.docKindManual)) {
    data.docKind = parsed.docKind;
  }

  await updateDocumentDerived(docId, data);

  // 标签真的变了 → 重跑一次归属判定（唯一命中自动补来源 / 并列进编译队列）。
  if (addedTags.length > 0) notifyMembership(fresh.ownerId, docId, "tags");
  logEvent("context.summary", { outcome: "ok", provider: model.providerId, model: model.model });
  return "ok";
}

/* ------- prisma / searchText 的薄封装：让上面的纯逻辑可被 verify 复用 ------- */

function prismaRow(docId: string) {
  return prisma.document.findUnique({
    where: { id: docId },
    select: {
      id: true,
      ownerId: true,
      title: true,
      content: true,
      inbox: true,
      tags: true,
      aiTags: true,
      tagRejected: true,
      summary: true,
      docKind: true,
      semanticsHash: true,
      summaryManual: true,
      docKindManual: true,
    },
  });
}

type SemanticsRow = NonNullable<Awaited<ReturnType<typeof prismaRow>>>;

/**
 * 把 AI 建议并进有效标签并落库（含 `aiTags` 快照与检索列）。
 *
 * 返回本次**真正新增**的标签；CAS 连续落空（用户同时改了标签）时返回空数组，
 * 下次内容变更会重新并——不覆盖用户刚做的改动比"一定采用"更重要。
 */
async function adoptSuggestedTags(
  docId: string,
  suggested: readonly string[],
  summary: string,
  firstRow: SemanticsRow,
): Promise<string[]> {
  let row = firstRow;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const { tags, added } = mergeAdoptedTags(
      parseTags(row.tags),
      suggested,
      parseTags(row.tagRejected),
    );
    const ok = await applyAdoptedTags({
      docId,
      tags,
      aiTags: suggested,
      searchText: buildSearchText({
        title: row.title,
        content: row.content,
        summary,
        tags,
      }),
      expectedTags: row.tags,
    });
    if (ok) return added;
    const next = await prismaRow(docId);
    if (!next) return [];
    row = next;
  }
  return [];
}

/* --------------------------- 防抖调度 --------------------------- */

/**
 * 上下文入库管线：语义字段 → 切片嵌入（P1）。
 * 两者独立成败（语义失败不影响切片），顺序保证代表向量能拿到新摘要。
 */
async function runContextPipeline(docId: string): Promise<void> {
  try {
    await runSemantics(docId);
  } catch (e) {
    // runSemantics 内部已把模型错误吃掉；到这里的是 DB 级异常——留痕不炸调度。
    logEvent("context.summary", { outcome: "error", reason: (e as Error).message.slice(0, 160) });
  }
  try {
    await ingestDocument(docId);
  } catch (e) {
    logEvent("context.ingest", { outcome: "error", reason: (e as Error).message.slice(0, 160) });
  }
}

/** docId → 计时器。同一文档的多次调度只保留最后一次（PATCH 5s 防抖的实现）。 */
const TIMERS = new Map<string, ReturnType<typeof setTimeout>>();

export function scheduleSemantics(docId: string, delayMs: number): void {
  const existing = TIMERS.get(docId);
  if (existing) clearTimeout(existing);
  const timer = setTimeout(() => {
    TIMERS.delete(docId);
    void runContextPipeline(docId);
  }, delayMs);
  // 不让挂起的计时器拖住进程退出（自托管 / dev 重启时的顺手考虑）。
  timer.unref?.();
  // 乐观写"已排队"：防抖窗口（PATCH 是 5s）+ 生成耗时里 UI 才有"正在生成"
  // 可显示。真正的结局由 runSemantics 落终态（草稿会被清回 ""）。
  // 文档可能刚被删：写失败静默，管线照旧。
  void setSemanticsStatus(docId, "queued");
}

export function cancelScheduledSemantics(docId: string): void {
  const existing = TIMERS.get(docId);
  if (existing) {
    clearTimeout(existing);
    TIMERS.delete(docId);
  }
}

/** PATCH 等内容变更路径用的标准防抖时长（§3.2：二次防抖 5s）。 */
export const SEMANTICS_DEBOUNCE_MS = 5_000;
