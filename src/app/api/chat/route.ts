import { NextRequest } from "next/server";

import { route } from "@/lib/api";
import { rateLimit } from "@/lib/rate-limit";
import { HttpError, requireUser } from "@/lib/session";
import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider, listTools } from "@/lib/extensions/registry";
import { zodToJsonSchema } from "@/lib/schema/zod-json-schema";
import { serializeBlockFence } from "@/lib/chat/block-fence";
import {
  logEvent,
  newTurnId,
  withTurnContext,
  type TurnContext,
} from "@/lib/observability";
// 服务端那一半：把 AsyncLocalStorage 装进门面层（不能 import 进客户端 bundle）。
import { ensureTurnStore } from "@/lib/observability-node";
import { MAX_TOOL_STEPS, runTool } from "@/lib/chat/tool-runner";
import { registerWikiTool } from "@/lib/wiki/wiki-tool";
import { registerAgentTool } from "@/lib/agent/chat-tool";
import { loadTaskConversationContext } from "@/lib/agent/task-chat-context.server";
import {
  isRetrievalTool,
  registerRetrievalTools,
  RetrievalTurnBudget,
} from "@/lib/chat/retrieval-tools";
import { taskFrameFromToolMeta } from "@/lib/chat/agent-task";
import {
  applyImageContext,
  MAX_IMAGES_PER_MESSAGE,
  MAX_IMAGE_BYTES,
} from "@/lib/chat/image-context";
import { resolveChatMessageImages } from "@/lib/media/message-image-resolve";
import { estimateImageBytes } from "@/lib/media/message-image";
import { decideContextIntent } from "@/lib/chat/context-intent";
import { buildContextPack } from "@/lib/retrieval";
import { loadDocRefContext } from "@/lib/chat/doc-ref-context";
import { loadProfileSection } from "@/lib/documents/profile";
import { normalizeDocRefs, type ChatDocRef } from "@/lib/chat/doc-refs";
import {
  isGatewayRejection,
  isToolsRejected,
  rememberToolsRejected,
} from "@/lib/chat/tool-gate";
import type {
  ChatMessage,
  ChatOptions,
  ToolCallRequest,
  ToolDefinition,
  ToolResult,
} from "@/lib/extensions/types";

/**
 * POST /api/chat
 *
 * 入参（JSON Body）：
 *   - providerId  必填，对应 Registry 中的 Provider.id，例如 "openai" / "deepseek"
 *   - model       必填，对应 Provider.listModels() 中的某个 id
 *   - messages    必填，ChatMessage[]，按对话顺序，包含 system / user / assistant
 *   - temperature 可选
 *   - maxTokens   可选
 *
 * 出参：NDJSON 流（每个 chunk 一行 JSON），方便前端用 ReadableStream 流式解析。
 *   - 正常帧：{ delta: string, done?: bool, usage?: { inputTokens, outputTokens } }
 *   - 错误帧：{ error: string }
 *
 * 工具（任务 3）：模型可以调用工具，服务端执行后把结果变成围栏文本写进同一条流。
 * 客户端因此**不需要知道工具的存在**——它拿到的仍然只是一段文本，块照旧解析。
 *
 * 路由用 nodejs runtime：edge runtime 也能跑 fetch，但本项目当前不会部署到 edge；
 * 选 nodejs 后未来要接 Prisma 持久化时不需要再迁移 runtime。
 */
export const runtime = "nodejs";
// 该路由依赖请求体，因此必须强制动态，禁用 Next 的构建期静态化。
export const dynamic = "force-dynamic";

/**
 * 钱包防护（docs/06-工程与基础设施/上线前准备方案.md §2.1/§2.2）：
 *   - 输入约束：条数与单条长度上限（超限 4xx 拒绝，不静默截断——截断会把
 *     system 提示词悄悄丢掉，模型行为突然变化比明确报错更糟）；
 *   - maxTokens 钳制：客户端传多大都不好使，服务端套上限；
 *   - 限流：per-user 每分钟 20 轮（进程内固定窗口，多实例再切共享后端）。
 */
const MAX_MESSAGES = 40;
const MAX_MESSAGE_CHARS = 32_000;
const MAX_TOKENS = 8192;
const CHAT_LIMIT_PER_MIN = 20;

/**
 * 上游看门狗："正在思考"永远不会自己结束的根治。
 *
 * `fetch` 与流读取都没有默认超时：上游网关挂了、连接被半开、或者吐完正文却
 * 不关连接（部分兼容网关不发 `[DONE]` 也不断流），请求就会一直挂着，
 * 前端只能对着"正在思考… 已等待 Ns"干等。两档超时统一在这里兜：
 *   - 首帧超时：请求发出后 60 秒一帧都没收到 → 判定上游无响应；
 *   - 空闲超时：已经开始出字后 120 秒没有新帧 → 判定断流。
 * 超时主动 abort 上游并把原因写成错误帧（前端据此结束等待态并展示原因）。
 */
const UPSTREAM_FIRST_FRAME_TIMEOUT_MS = 60_000;
const UPSTREAM_IDLE_TIMEOUT_MS = 120_000;

type ChatRequestMessage = ChatMessage & { docRefs?: ChatDocRef[] };

/** 把一节上下文追加进首条 system 消息；没有 system 就在最前面补一条。 */
function appendSystemSection(messages: ChatMessage[], section: string): ChatMessage[] {
  const systemIndex = messages.findIndex((m) => m.role === "system");
  if (systemIndex >= 0) {
    return messages.map((m, i) =>
      i === systemIndex ? { ...m, content: `${m.content}\n\n${section}` } : m,
    );
  }
  return [{ role: "system", content: section }, ...messages];
}

export const POST = route(async function (req: NextRequest): Promise<Response> {
  // 登录闸门：chat 是唯一花钱的入口，匿名请求在这就停了。
  const user = await requireUser(req);

  const rl = rateLimit(`chat:${user.id}`, CHAT_LIMIT_PER_MIN, 60_000);
  if (!rl.ok) {
    throw new HttpError(429, `请求太频繁，请 ${rl.retryAfter} 秒后再试`);
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return Response.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  // 入参校验：所有字段缺失时给出明确报错，便于前端排错。
  const params = body as Partial<{
    providerId: string;
    model: string;
    messages: ChatMessage[];
    temperature: number;
    maxTokens: number;
    /**
     * 可选：对话 id。客户端传了它，这一轮的事件就能跟某段对话串起来
     * （否则只能按 turnId 串单轮）。前端还没传，先留着口子。
     */
    conversationId: string;
  }>;
  if (!params.providerId || !params.model || !Array.isArray(params.messages)) {
    return Response.json(
      { error: "缺少必要字段：providerId / model / messages" },
      { status: 400 },
    );
  }

  // 输入约束：超限明确拒绝（见上方常量注释）。
  if (params.messages.length > MAX_MESSAGES) {
    return Response.json(
      { error: `消息条数超过上限（${params.messages.length} > ${MAX_MESSAGES}）` },
      { status: 400 },
    );
  }
  const oversized = params.messages.find((m) => (m?.content ?? "").length > MAX_MESSAGE_CHARS);
  if (oversized) {
    return Response.json(
      { error: `单条消息超过长度上限（${MAX_MESSAGE_CHARS} 字符）` },
      { status: 400 },
    );
  }
  // 历史消息的图片落库后只有附件引用（P1 外置）：组装请求前还原成 dataUrl。
  // 在这里解析一次，后面的体积闸门 / 视觉闸门 / 上下文收敛全部零改动。
  // 解析不到（已删 / 越权 / 文件丢失）的图会被丢弃并留痕，不阻断整轮回答。
  const resolved = await resolveChatMessageImages(params.messages ?? [], user.id);
  params.messages = resolved.messages;

  // 图片入参约束（docs/02-3D与世界块/画板方案.md §4.2）：数量与体积双重上限，超限明确拒绝。
  const hasImages = params.messages.some(
    (m) => Array.isArray(m?.images) && m.images.length > 0,
  );
  if (hasImages) {
    for (const m of params.messages) {
      if (!m?.images || m.images.length === 0) continue;
      if (m.images.length > MAX_IMAGES_PER_MESSAGE) {
        return Response.json(
          { error: `单条消息图片数量超过上限（${m.images.length} > ${MAX_IMAGES_PER_MESSAGE}）` },
          { status: 400 },
        );
      }
      const tooBig = m.images.find(
        (img) => estimateImageBytes(img?.dataUrl ?? "") > MAX_IMAGE_BYTES,
      );
      if (tooBig) {
        return Response.json(
          { error: "单张图片超过体积上限（2MB）" },
          { status: 413 },
        );
      }
    }
  }

  // maxTokens 钳制：客户端的值只是建议，上限在这里。
  const maxTokens =
    typeof params.maxTokens === "number" && params.maxTokens > 0
      ? Math.min(Math.floor(params.maxTokens), MAX_TOKENS)
      : undefined;

  // 与 /api/models 同理：Registry 必须在本进程内确定就绪，否则会误报"未注册的 Provider"。
  ensureExtensions();
  // wiki_upsert（智库 P1）是服务端写库工具，独立注册避免 prisma 进客户端 bundle；
  // 模块级守卫保证幂等（本路由模块实例可能被 HMR 重建，重复调用无害）。
  registerWikiTool();
  // dispatch_task（B1）：对话 → 任务层的桥。同为服务端写库工具，注册口径一致。
  registerAgentTool();
  // 只读检索三件套（docs/05-对话与Agent/对话检索工具方案.md）：复用 MCP handler，
  // 同样只在服务端入口注册，避免 prisma 进客户端 bundle。
  registerRetrievalTools();
  const provider = getProvider(params.providerId);
  if (!provider) {
    return Response.json(
      { error: `未注册的 Provider："${params.providerId}"` },
      { status: 404 },
    );
  }
  // 凭据闸门：供应商没配 Key 时在建流之前就回 4xx，而不是先建流、再在
  // streamChat 里抛错——那种失败一旦错误帧丢失（或流没关），前端就停在
  // "正在思考"上。这里给出可行动的原因，用户换模型即可。
  if (provider.isConfigured?.() === false) {
    return Response.json(
      {
        error: `模型供应商「${provider.displayName}」未配置调用凭据，请换一个已配置的模型，或在服务端补齐它的 API Key 环境变量`,
      },
      { status: 400 },
    );
  }

  // 工具：把"块由谁产出"从模型手里拿回来。
  //
  // 只有模型明确声明支持工具时才带（ModelInfo.supportsTools === true）：
  // 给不支持的网关发 tools 字段可能直接 400，宁可这一轮退回"模型手写围栏"，
  // 也不要整条对话起不来。
  // listModels 允许是异步的（扩展可以动态拉取模型清单），所以要 await。
  const models = (await provider.listModels()) ?? [];
  // 模型白名单：不在 provider 可用清单里的模型一律拒绝——
  // 客户端传的 model 只能从这份清单里挑，这是 §2.1"白名单服务端定死"的落点。
  if (!models.some((m) => m.id === params.model)) {
    return Response.json(
      { error: `模型不在可用清单："${params.model}"` },
      { status: 404 },
    );
  }
  const declared =
    models.find((m) => m.id === params.model)?.supportsTools === true;
  // 声明之外还有一层"试出来的结论"：这一对之前被网关 4xx 拒过就别再带了，
  // 否则每个请求都要先白撞一次 400（记忆在 lib/chat/tool-gate.ts）。
  const remembered = isToolsRejected(params.providerId, params.model);
  const supportsTools = declared && !remembered;
  // 用 let 而不是 const：一旦某个网关因为不认 tools 字段而拒绝请求，
  // 本轮后续步骤会把它清空（见下面的 startStream）。
  let toolDefs: ToolDefinition[] = supportsTools
    ? listTools().map((t) => ({
        name: t.name,
        description: t.description,
        parameters: zodToJsonSchema(t.parameters),
      }))
    : [];

  // 观测上下文：本轮所有事件自动带上 turnId / provider / model，
  // 不用在每个调用点手传——ALS 会沿异步延续传播，start() 里的 runTool
  // 与它内部的 emit_component 都在同一条链上。
  ensureTurnStore();
  const turn: TurnContext = {
    turnId: newTurnId(),
    conversationId: params.conversationId,
    providerId: params.providerId,
    model: params.model,
  };

  return withTurnContext(turn, () => {
    // 观测点：本轮到底带没带工具。这是后面所有工具事件的分母——
    // 没有它，就无法区分"模型不爱用工具"和"我们根本没给工具"。
    logEvent("chat.tools", {
      provider: params.providerId,
      model: params.model,
      supportsTools, // 本轮实际带不带（下面两个字段解释"为什么"）
      declared, // 模型清单里的声明
      remembered, // 本进程内之前被 4xx 拒过
      tools: toolDefs.length,
    });

    try {
      // 把 ProviderSpec 的 AsyncIterable<StreamChunk> 转成前端友好的 NDJSON 字节流：
      // 每帧一行 JSON，字段名稳定（delta/done/usage/error），便于客户端按行 split。
      const encoder = new TextEncoder();
      const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
          const write = (frame: unknown) => {
            try {
              controller.enqueue(encoder.encode(JSON.stringify(frame) + "\n"));
            } catch {
              // 客户端已断开（用户点停止 / 关页面）：写不进去不算错误。
            }
          };

          const usage = { inputTokens: 0, outputTokens: 0 };

          /**
           * 上游信号：客户端断开与看门狗合并成一份，provider 的 fetch 只认它。
           * （直接传 req.signal 的话，上游挂住时我们没有任何手段中断。）
           */
          const upstream = new AbortController();
          const onClientAbort = () => upstream.abort();
          if (req.signal.aborted) upstream.abort();
          else req.signal.addEventListener("abort", onClientAbort);

          /** 看门狗：每收到一帧就重排一次；超时 abort 上游并记下原因。 */
          let watchdog: ReturnType<typeof setTimeout> | null = null;
          let sawFrame = false;
          let watchdogReason: "first_frame" | "idle" | null = null;
          const disarmWatchdog = () => {
            if (watchdog) {
              clearTimeout(watchdog);
              watchdog = null;
            }
          };
          const armWatchdog = () => {
            disarmWatchdog();
            watchdog = setTimeout(
              () => {
                watchdogReason = sawFrame ? "idle" : "first_frame";
                upstream.abort();
              },
              sawFrame ? UPSTREAM_IDLE_TIMEOUT_MS : UPSTREAM_FIRST_FRAME_TIMEOUT_MS,
            );
          };
          const cleanupWatchdog = () => {
            disarmWatchdog();
            req.signal.removeEventListener("abort", onClientAbort);
          };
          // 图片上下文收敛（docs/02-3D与世界块/画板方案.md §4.2）：只对声明了 supportsVision 的模型
          // 发图；只保留最近 N 条消息内的图片，其余替换成占位文本。收敛只影响
          // 这次请求，存储层（Message.attachments）仍是完整图片。
          const supportsVision =
            models.find((m) => m.id === params.model)?.supportsVision === true;
          const requestMessages = params.messages as ChatRequestMessage[];
          // docRefs 是服务端注入用的附加信息，不随协议消息透传给上游 Provider。
          const protocolMessages: ChatMessage[] = requestMessages.map(
            ({ docRefs: _docRefs, ...message }) => message,
          );
          let messages: ChatMessage[] = applyImageContext(protocolMessages, {
            supportsVision,
          });

          // 文档引用注入（docs/05-对话与Agent/对话右栏上下文面板方案.md）：
          // 用户本轮显式引用的文档优先于 L1 自动检索——注入成功后不再自动检索，
          // 避免无关文档挤占上下文；引用检索模式下由模型自行调用 read_doc。
          const lastUserRequest = [...requestMessages]
            .reverse()
            .find((m) => m.role === "user");
          const lastUserDocRefs = normalizeDocRefs(lastUserRequest?.docRefs);
          let docFallbackText: string | null = null;
          let hasDocRefContext = false;
          if (lastUserDocRefs.length > 0) {
            try {
              const injection = await loadDocRefContext(
                lastUserDocRefs,
                user.id,
                supportsTools,
              );
              if (injection?.text) {
                messages = appendSystemSection(messages, injection.text);
                docFallbackText = injection.fallbackText;
                hasDocRefContext = true;
                logEvent("chat.doc_refs", {
                  outcome: "injected",
                  requested: injection.requested,
                  docs: injection.docIds.length,
                  docIds: injection.docIds.join(","),
                  full: injection.injectedFull,
                  reference: injection.injectedReference,
                  skipped: injection.skipped,
                  chars: injection.text.length,
                  supportsTools,
                });
              } else {
                logEvent("chat.doc_refs", {
                  outcome: "skipped",
                  reason: injection ? "no_visible_docs" : "empty_refs",
                  requested: lastUserDocRefs.length,
                  skipped: injection?.skipped ?? lastUserDocRefs.length,
                });
              }
            } catch (e) {
              logEvent(
                "chat.doc_refs",
                { outcome: "error", reason: (e as Error).message.slice(0, 160) },
                "warn",
              );
            }
          }

          // P2 上下文注入（docs/03-文档系统与协作/上下文系统设计.md §5.1）：
          // 取末轮用户输入 → L1 意图判定 → 混合检索 → 组包 → 追加进首条 system 消息。
          // 三道闸门都在 buildContextPack / decideContextIntent 内；注入失败绝不打断
          // 对话（上下文是锦上添花，不是回答的前提），失败打 error 事件留痕。
          if (hasDocRefContext) {
            logEvent("context.inject", {
              outcome: "skipped",
              gate: "doc-refs",
              intent: "explicit_doc_refs",
            });
          } else {
            try {
              const lastUser = [...protocolMessages]
                .reverse()
                .find((m) => m.role === "user" && m.content.trim());
              const decision = decideContextIntent(lastUser?.content ?? "");
              if (decision.search) {
                // 状态帧①：检索开始。检索要等 embedding + 两次 SQL（1~3s），
                // 先告诉前端"在查文档"，别让用户对着"正在思考"干等。
                write({ status: { stage: "context_search" } });
                const pack = await buildContextPack(lastUser!.content, user.id);
                // 状态帧②：检索完成。docs=0 表示没查到相关文档（L0 闸门拦下），
                // 前端可以提示"凭已有知识回答"；docs>0 表示已注入，等首 delta
                // 时该状态被清掉、气泡开始正常渲染正文。
                write({
                  status: { stage: "context_found", docs: pack.docIds.length },
                });
                if (pack.text) {
                  // system prompt 是客户端组装的（块清单按本轮输入裁剪），服务端只做
                  // "追加一节"：设计稿写的"放在块清单之前"落不了地，改成一节带清晰
                  // 标题的追加文本——模型对位置不敏感，对标题敏感。不进客户端缓存
                  // 结构（§八-6），不改 CACHE_BUSTER。
                  messages = appendSystemSection(messages, pack.text);
                }
                logEvent("context.inject", {
                  outcome: pack.text ? "injected" : "skipped",
                  gate: pack.text ? "l0-passed" : "l0-empty",
                  intent: decision.reason,
                  docs: pack.docIds.length,
                  docIds: pack.docIds.join(","),
                  chars: pack.chars,
                  droppedChunks: pack.droppedChunks,
                  droppedDocs: pack.droppedDocs,
                });
              } else {
                logEvent("context.inject", {
                  outcome: "skipped",
                  gate: "l1-blocked",
                  intent: decision.reason,
                });
              }
            } catch (e) {
              // 检索挂了也要把状态帧收尾：否则前端会一直停在"正在检索"，
              // 而真实原因只是注入失败、回答本身照常进行。
              write({ status: { stage: "context_found", docs: 0 } });
              logEvent(
                "context.inject",
                { outcome: "error", reason: (e as Error).message.slice(0, 160) },
                "warn",
              );
            }
          }

          // 画像注入（批 5 A7「记忆即文档」）：用户自己维护的 profile 文档注入一小节，
          // 让跨会话的偏好 / 背景有稳定落点。预算独立且很小（见 profile-render），
          // `LOOM_PROFILE_INJECT=0` 可关；失败不打断对话只留痕。
          try {
            const profile = await loadProfileSection(user.id);
            if (profile) {
              messages = appendSystemSection(messages, profile.text);
              logEvent("chat.profile", {
                outcome: "injected",
                docs: profile.docs,
                chars: profile.text.length,
              });
            } else {
              logEvent("chat.profile", { outcome: "skipped", reason: "empty_or_disabled" });
            }
          } catch (e) {
            logEvent(
              "chat.profile",
              { outcome: "error", reason: (e as Error).message.slice(0, 160) },
              "warn",
            );
          }

          // 任务对话上下文（任务对话收敛方案 P3）：会话已是任务对话时，把本会话
          // 最近任务的摘要与提案清单追加进 system，供追问与生成跟进任务；知识
          // 对话按 kind 直接跳过（loader 内判定），注入失败不打断对话、只留痕。
          if (params.conversationId) {
            try {
              const taskSection = await loadTaskConversationContext({
                ownerId: user.id,
                conversationId: params.conversationId,
              });
              if (taskSection) {
                messages = appendSystemSection(messages, taskSection);
                logEvent("chat.task_context", {
                  outcome: "injected",
                  chars: taskSection.length,
                });
              }
            } catch (e) {
              logEvent(
                "chat.task_context",
                {
                  outcome: "error",
                  reason:
                    e instanceof Error ? e.message.slice(0, 160) : "unknown",
                },
                "warn",
              );
            }
          }

          try {
            // 工具循环：模型可能"调工具 → 拿到结果 → 继续说"，所以最多跑几步。
            // 步数上限是防呆：模型万一陷入反复调用，不能无限烧 token。
            // 带 tools 的请求被网关拒绝时（不少 OpenAI-兼容网关不认这个字段，直接 400），
            // 自动去掉工具重试一次。这是任务 5a 里"失败自愈"最实际的一处：
            // 与其靠 supportsTools 标记猜，不如让请求自己证明，失败了就退回手写围栏。
            // 只在**启动阶段**重试——此时一个字节都还没吐给前端，重来不会重复输出。
            const startStream = async (msgs: ChatMessage[]) => {
              try {
                return await provider.streamChat({
                  model: params.model!,
                  messages: msgs,
                  temperature: params.temperature,
                  maxTokens,
                  tools: toolDefs,
                  signal: upstream.signal,
                } satisfies ChatOptions);
              } catch (e) {
                // 被看门狗 / 客户端断开中止时不再重试：信号已作废，重试只会立刻再失败。
                if (toolDefs.length === 0 || upstream.signal.aborted) throw e;
                toolDefs = []; // 后续步骤也不再带工具，否则每一步都会先撞一次 400
                // 4xx 才记：它是"网关不接受这个请求形状"，结论稳定，值得记住；
                // 5xx / 网络错误是暂时的，不能因为抖一下就把工具永久关掉。
                const rejection = isGatewayRejection(e);
                if (rejection) {
                  rememberToolsRejected(params.providerId, params.model);
                }
                // 观测点：声明支持工具、实际却被网关拒绝。这是 supportsTools 标记不可信的
                // 直接证据（自定义网关最常见），也是"模型手写围栏"的重新启用信号。
                logEvent("chat.tools", {
                  provider: params.providerId,
                  model: params.model,
                  outcome: "gateway_rejected_tools",
                  remembered: rejection, // 记下了 → 之后的请求不会再白撞一次
                  tools: 0,
                });
                const retryMessages = docFallbackText
                  ? appendSystemSection(msgs, docFallbackText)
                  : msgs;
                if (docFallbackText) {
                  logEvent("chat.doc_refs", {
                    outcome: "fallback_full",
                    reason: "gateway_rejected_tools",
                    chars: docFallbackText.length,
                  });
                }
                return await provider.streamChat({
                  model: params.model!,
                  messages: retryMessages,
                  temperature: params.temperature,
                  maxTokens,
                  signal: upstream.signal,
                } satisfies ChatOptions);
              }
            };

            // 单轮检索预算（docs/05-对话与Agent/对话检索工具方案.md §4.3 D7）：
            // 同参去重 / 次数上限 / 字符上限，跨工具循环的所有步骤共用一份。
            const retrievalBudget = new RetrievalTurnBudget();

            for (let step = 0; step < MAX_TOOL_STEPS; step += 1) {
              // 每一步都是一次新的上游请求：首帧计时重来。
              sawFrame = false;
              armWatchdog();
              const chunkStream = await startStream(messages);

              let text = "";
              /** 本步思维链（DeepSeek thinking mode）：带工具调用时必须原样回传。 */
              let reasoning = "";
              const calls: ToolCallRequest[] = [];
              /** 需要回传给模型的工具结果（文字型工具才有）。 */
              const toolMessages: ChatMessage[] = [];
              let producedBlock = false;

              for await (const chunk of chunkStream) {
                // 收到任何一帧（正文 / 思维链 / 工具 / 用量）都算"上游还活着"。
                sawFrame = true;
                armWatchdog();
                if (chunk.delta) {
                  text += chunk.delta;
                  write({ delta: chunk.delta });
                }
                if (chunk.reasoning) reasoning += chunk.reasoning;
                if (chunk.usage) {
                  usage.inputTokens += chunk.usage.inputTokens ?? 0;
                  usage.outputTokens += chunk.usage.outputTokens ?? 0;
                }

                if (chunk.toolCall) {
                  calls.push(chunk.toolCall);
                  // 调用方身份来自服务端会话校验（requireUser），绝不信模型自报：
                  // wiki_upsert 这类写库工具的归属依据（智库 P1 任务 1.1）。
                  // 整理仪式感（阶段三 E）：执行前发一帧"正在整理"（带标题与
                  // 来源数），前端据此把等待态换成整理卡。
                  const isWikiUpsert = chunk.toolCall.name === "wiki_upsert";
                  const isDispatchTask = chunk.toolCall.name === "dispatch_task";
                  if (isWikiUpsert) {
                    const args = chunk.toolCall.args as { page?: string; sourceDocIds?: string[] };
                    write({
                      status: {
                        stage: "wiki_upsert",
                        title: typeof args.page === "string" ? args.page : undefined,
                        sources: Array.isArray(args.sourceDocIds) ? args.sourceDocIds.length : undefined,
                      },
                    });
                  }

                  // 检索工具走预算闸门；其它工具保持原有执行路径。
                  // 预算是"同参缓存 → 次数 → 字符"三道，触顶不抛错，只回传一句
                  // 收尾指令给模型（D10：不让工具护栏打断整轮对话）。
                  let result: ToolResult;
                  if (isRetrievalTool(chunk.toolCall.name)) {
                    const gate = retrievalBudget.gate(
                      chunk.toolCall.name,
                      chunk.toolCall.args,
                    );
                    if (gate.kind === "cached") {
                      result = gate.result;
                    } else if (gate.kind === "over_budget") {
                      result = { text: gate.text };
                      logEvent("chat.retrieval", {
                        tool: chunk.toolCall.name,
                        outcome: "over_budget",
                      });
                    } else {
                      // 状态帧：检索要等 embedding + SQL，先告诉前端"在查文档"。
                      write({ status: { stage: "context_search" } });
                      result = await runTool(chunk.toolCall, {
                        ownerId: user.id,
                        conversationId: params.conversationId,
                      });
                      retrievalBudget.record(
                        chunk.toolCall.name,
                        chunk.toolCall.args,
                        result,
                      );
                      const docs = resultDocs(result);
                      write({ status: { stage: "context_found", docs } });
                      logEvent("chat.retrieval", {
                        tool: chunk.toolCall.name,
                        outcome: "ok",
                        docs,
                        chars: "text" in result ? result.text.length : 0,
                      });
                    }
                  } else {
                    result = await runTool(chunk.toolCall, {
                      ownerId: user.id,
                      conversationId: params.conversationId,
                    });
                  }
                  // 整理完成帧：meta（outcome/docId/kept/dropped）是真实落库结果。
                  if (isWikiUpsert && "text" in result && result.meta) {
                    const meta = result.meta as {
                      outcome?: "created" | "merged" | "noop";
                      title?: string;
                      docId?: string;
                      kept?: number;
                      dropped?: number;
                    };
                    write({
                      status: {
                        stage: "wiki_upsert_done",
                        outcome: meta.outcome,
                        title: meta.title,
                        docId: meta.docId,
                        kept: meta.kept,
                        dropped: meta.dropped,
                      },
                    });
                  }
                  // 派发任务：把真实 taskId 作为状态帧回流，前端据此渲染任务卡。
                  // 与 wiki_upsert 同款：只透传工具 meta 里的真实结果，不造假。
                  if (isDispatchTask && "text" in result) {
                    const frame = taskFrameFromToolMeta(result.meta);
                    if (frame) write({ status: frame });
                  }
                  if ("block" in result) {
                    // 块直接以围栏文本写进回复流——客户端按块协议照常解析，
                    // 它并不需要知道这个块是工具产出的还是模型手写的。
                    write({
                      delta: serializeBlockFence(
                        result.block.kind,
                        result.block.payload,
                      ),
                    });
                    producedBlock = true;
                  } else {
                    toolMessages.push({
                      role: "tool",
                      content: result.text,
                      toolCallId: chunk.toolCall.id,
                    });
                  }
                }
              }

              // 本步的上游流已结束：工具执行 / 下一轮准备不计入"上游空闲"。
              disarmWatchdog();

              // 产出过块就收工：块本身就是这一轮要给的东西，再续一轮只是多烧一次请求。
              // 模型想在块后面补话，应该在调用工具之前说完（提示词里会讲明）。
              if (producedBlock || toolMessages.length === 0) break;

              // 没产出块：把"我调了什么"和"工具回了什么"补进上下文，让模型接着说。
              // reasoning 一并带回：DeepSeek thinking mode 下，发生过工具调用的
              // assistant 消息缺 `reasoning_content` 会在下一轮 400。
              messages = [
                ...messages,
                { role: "assistant", content: text, toolCalls: calls, reasoning },
                ...toolMessages,
              ];
            }

            write({ done: true, usage });
            controller.close();
          } catch (e) {
            // 单帧错误不会让前端拿不到已经吐出的内容；只把错误作为尾帧。
            const base = e instanceof Error ? e.message : String(e);
            // 看门狗触发的中止换成用户能看懂的原因：不暴露 AbortError 这种内部措辞。
            const message = watchdogReason
              ? watchdogReason === "first_frame"
                ? `上游 ${UPSTREAM_FIRST_FRAME_TIMEOUT_MS / 1000} 秒没有返回任何内容，已中断本次请求（可直接重试，或换个模型）`
                : `上游 ${UPSTREAM_IDLE_TIMEOUT_MS / 1000} 秒没有新数据，已中断本次请求（可直接重试）`
              : base;
            if (watchdogReason) {
              logEvent(
                "chat.watchdog",
                { reason: watchdogReason, model: params.model },
                "warn",
              );
            }
            write({ error: message });
            // 收尾帧：错误也必须显式结束这一轮，否则前端（以及未来的其它消费者）
            // 会一直停在"正在思考"上。
            write({ done: true, usage });
            controller.close();
          } finally {
            cleanupWatchdog();
          }
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "application/json; charset=utf-8",
          // 关闭 nginx 这类反代的缓冲，让首字节尽快到达浏览器。
          "Cache-Control": "no-cache, no-transform",
          "X-Accel-Buffering": "no",
        },
      });
    } catch (e) {
      // 启动阶段就失败（鉴权错误、参数错误等）走常规 JSON 错误。
      const message = e instanceof Error ? e.message : String(e);
      return Response.json({ error: message }, { status: 500 });
    }
  });
});

/** 从工具结果的 meta 里取回本篇数，缺省 0（状态帧只透传真实结果，不猜）。 */
function resultDocs(result: ToolResult): number {
  if (!("text" in result)) return 0;
  const docs = result.meta?.docs;
  return typeof docs === "number" ? docs : 0;
}