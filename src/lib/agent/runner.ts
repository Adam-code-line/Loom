import { ensureExtensions } from "@/lib/extensions/loader";
import { getProvider } from "@/lib/extensions/registry";
import { runTool } from "@/lib/chat/tool-runner";
import { zodToJsonSchema } from "@/lib/schema/zod-json-schema";
import { logEvent, newTurnId, withTurnContext } from "@/lib/observability";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { prisma } from "@/lib/db";
import { lintWiki } from "@/lib/wiki/lint";
import type { LintDocInput } from "@/lib/wiki/lint";
import type { ChatMessage, ToolCallRequest, ToolDefinition } from "@/lib/extensions/types";

import { buildTaskMessages } from "./prompts";
import { failAgentTask, finishAgentTask, updateTaskProgress } from "./queue";
import { buildAgentTools, type AgentRunState } from "./tools";
import { clusterByTags, type ClusterDoc } from "./clusters";
import {
  FINISH_TOOL,
  isImplementedKind,
  parseBudget,
  parseTaskScope,
  type AgentToolContext,
  type TaskBudget,
  type TaskKind,
  type TaskScope,
  type TaskStats,
} from "./types";

/**
 * Agent 任务循环（docs/Agent编排方案.md §5.3，A0）。
 *
 * 流程：预计算（确定性、不花 token）→ Provider 工具循环（预算参数化）
 * → 强制 finish_task 收尾 → 落库终态 + 事件。
 *
 * 三条与聊天循环的本质差异：
 *   - 步数/ token / 时限都来自任务预算，超了一律 failed + reason（不静默截断）；
 *   - 产出不写回复流，写的是任务行与（A1 起）待签收提案；
 *   - 没有 finish_task 就结束 = failed("missing_finish")，不把半成品当完成。
 */

/** 连续多少步"既没调工具也没收尾"就提前终止（防模型空转烧预算）。 */
const IDLE_LIMIT = 3;

/**
 * 执行一条任务（worker 抢占后调用）。
 *
 * 自包含：任何路径都以"写终态 + 打事件"收场，不向调用方抛错——
 * worker 的循环只负责抢占与睡眠。
 */
export async function runAgentTask(taskId: string): Promise<void> {
  const task = await prisma.agentTask.findUnique({ where: { id: taskId } });
  if (!task || task.status !== "running") return;

  const kind = task.kind as TaskKind;
  const budget = parseBudget(task.budget, kind);
  const scope = parseTaskScope(task.scope);
  const startedAt = Date.now();
  const stats: TaskStats = { steps: 0, tokens: 0, ms: 0 };

  // 任务内所有事件带同一个 turnId（与聊天同一套排查方式，方案 §10）。
  await withTurnContext(
    { turnId: newTurnId(), providerId: task.providerId, model: task.modelId },
    () => execute(task, kind, budget, scope, startedAt, stats),
  );
}

async function execute(
  task: { id: string; ownerId: string; goal: string; providerId: string; modelId: string },
  kind: TaskKind,
  budget: TaskBudget,
  scope: TaskScope,
  startedAt: number,
  stats: TaskStats,
): Promise<void> {
  const fail = async (reason: string): Promise<void> => {
    stats.ms = Date.now() - startedAt;
    logEvent("agent.task.failed", {
      taskId: task.id.slice(0, 8),
      kind,
      reason,
      step: stats.steps,
      tokens: stats.tokens,
    });
    await failAgentTask(task.id, reason, { stats });
  };

  /**
   * 预算耗尽时的收场（A4）：wiki_compile 是唯一允许多轮产出、可以「部分完成」的 kind——
   * 已产出提案 → 软着陆到 awaiting_review（提案仍可签收，不白烧预算）；
   * 零提案 → 照常 failed。其他 kind 一律失败，不粉饰完成度。
   */
  const settle = async (reason: "timeout" | "budget_tokens" | "step_limit"): Promise<void> => {
    const proposals =
      kind === "wiki_compile"
        ? await prisma.agentProposal.count({ where: { taskId: task.id } })
        : 0;
    if (kind === "wiki_compile" && proposals > 0) {
      const ms = Date.now() - startedAt;
      // 状态看「还有没有待签收」：跑动期间用户已签收完的话直接 done，不留幽灵任务。
      const pending = await prisma.agentProposal.count({
        where: { taskId: task.id, status: "pending" },
      });
      await finishAgentTask(task.id, pending > 0 ? "awaiting_review" : "done", {
        summary: `部分完成（预算耗尽：${reason}）：已产出 ${proposals} 条提案，其余待续。`,
        proposals,
        stats: { ...stats, ms },
      });
      logEvent("agent.task.partial", {
        taskId: task.id.slice(0, 8),
        kind,
        reason,
        proposals,
        step: stats.steps,
        tokens: stats.tokens,
      });
      return;
    }
    await fail(reason);
  };

  if (!isImplementedKind(kind)) {
    await fail("kind_not_implemented");
    return;
  }

  ensureExtensions();
  const provider = getProvider(task.providerId);
  if (!provider) {
    await fail("provider_missing");
    return;
  }
  const models = (await Promise.resolve(provider.listModels())) ?? [];
  const model = models.find((m) => m.id === task.modelId);
  if (!model) {
    await fail("model_missing");
    return;
  }
  if (model.supportsTools !== true) {
    await fail("model_no_tools");
    return;
  }

  const precomputed = await precompute(task.ownerId, scope, kind, budget);
  logEvent("agent.task.started", {
    taskId: task.id.slice(0, 8),
    kind,
    docs: precomputed.docs,
    steps0: budget.maxSteps,
  });

  const state: AgentRunState = {};
  const tools = buildAgentTools({ id: task.id, ownerId: task.ownerId, kind }, state);
  const defs: ToolDefinition[] = [...tools.values()].map((t) => ({
    name: t.name,
    description: t.description,
    parameters: zodToJsonSchema(t.parameters),
  }));
  const ctx: AgentToolContext = { ownerId: task.ownerId, taskId: task.id, taskKind: kind };
  let messages = buildTaskMessages({ kind, goal: task.goal, scope }, precomputed.text);

  let idle = 0;
  for (let step = 1; step <= budget.maxSteps; step += 1) {
    const remaining = budget.timeoutMs - (Date.now() - startedAt);
    if (remaining <= 0) {
      await settle("timeout");
      return;
    }

    let text = "";
    const calls: ToolCallRequest[] = [];
    try {
      const stream = await provider.streamChat({
        model: task.modelId,
        messages,
        tools: defs,
        // 超时信号下到 Provider（fetch 层），挂住的请求在时限内自己断。
        signal: AbortSignal.timeout(remaining),
      });
      for await (const chunk of stream) {
        if (chunk.delta) text += chunk.delta;
        if (chunk.usage) {
          stats.tokens += (chunk.usage.inputTokens ?? 0) + (chunk.usage.outputTokens ?? 0);
        }
        if (chunk.toolCall) calls.push(chunk.toolCall);
      }
    } catch (e) {
      const isTimeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      if (isTimeout) {
        await settle("timeout");
        return;
      }
      const message = e instanceof Error ? e.message : String(e);
      await fail(`provider_error: ${message.slice(0, 120)}`);
      return;
    }

    stats.steps = step;
    logEvent("agent.step", {
      taskId: task.id.slice(0, 8),
      step,
      tool: calls.map((c) => c.name).join(",") || "(none)",
      tokens: stats.tokens,
    });
    // 进度落库（任务台轮询用）：每一步一行，不随 token 刷。
    await updateTaskProgress(task.id, { ...stats, ms: Date.now() - startedAt });

    if (stats.tokens > budget.maxTokens) {
      await settle("budget_tokens");
      return;
    }

    if (calls.length === 0) {
      // 只说不动手：给模型连续几次机会后提前终止（不烧穿预算）。
      idle += 1;
      if (idle >= IDLE_LIMIT) {
        await fail("idle_no_tools");
        return;
      }
      messages = [...messages, { role: "assistant", content: text }];
      continue;
    }
    idle = 0;

    const toolMessages: ChatMessage[] = [];
    let finished = false;
    for (const call of calls) {
      // 任务工具表是闭包构造的子集；校验 / 自愈 / 事件与聊天工具同一执行器。
      const result = await runTool(call, ctx, (name) => tools.get(name));
      if (call.name === FINISH_TOOL && state.finish) finished = true;
      if ("text" in result) {
        toolMessages.push({ role: "tool", content: result.text, toolCallId: call.id });
      }
    }
    if (finished) {
      const ms = Date.now() - startedAt;
      const summary = state.finish!.summary;
      // 有提案 → awaiting_review（任务台待签收）；没有 → done（A0 的 custom 走这条路）。
      // 判定用「还有没有待签收」：模型调用期间用户可能已把提案签收完，此时直接 done。
      const [proposals, pending] = await Promise.all([
        prisma.agentProposal.count({ where: { taskId: task.id } }),
        prisma.agentProposal.count({ where: { taskId: task.id, status: "pending" } }),
      ]);
      const status = pending > 0 ? "awaiting_review" : "done";
      await finishAgentTask(task.id, status, { summary, proposals, stats: { ...stats, ms } });
      logEvent("agent.task.finished", {
        taskId: task.id.slice(0, 8),
        kind,
        proposals,
        steps: stats.steps,
        tokens: stats.tokens,
        ms,
      });
      return;
    }
    messages = [...messages, { role: "assistant", content: text, toolCalls: calls }, ...toolMessages];
  }

  await settle("step_limit");
}

/** 预计算（确定性，不花 token）：库内概况进提示词，规模决定任务可行性。 */
async function precompute(
  ownerId: string,
  scope: TaskScope,
  kind: TaskKind,
  budget: TaskBudget,
): Promise<{ docs: number; text: string }> {
  const visibility = await loadVisibility(ownerId);
  const visible = docVisibleWhere(visibility, "view");

  if (kind === "inbox_triage") {
    // 收件箱整理：草稿清单 + 目录清单（模型没工具查目录，folderId 从这里选）。
    const [inboxDocs, folderRows] = await Promise.all([
      prisma.document.findMany({
        where: {
          AND: [
            visible,
            { inbox: true },
            ...(scope.folderId ? [{ folderId: scope.folderId }] : []),
            ...(scope.docIds?.length ? [{ id: { in: scope.docIds } }] : []),
          ],
        },
        orderBy: { updatedAt: "desc" },
        take: budget.maxDocs,
        select: {
          id: true,
          title: true,
          summary: true,
          aiTags: true,
          tags: true,
          docKind: true,
          updatedAt: true,
        },
      }),
      prisma.folder.findMany({
        where: { ownerId },
        select: { id: true, name: true, parentId: true },
        take: 50,
      }),
    ]);

    const lines: string[] = [];
    if (inboxDocs.length === 0) {
      lines.push(
        "【收件箱清单】收件箱里没有草稿（inbox=0）。没有可整理的内容：直接 finish_task 如实说明，不要编造提案。",
      );
    } else {
      lines.push(
        `【收件箱清单】共 ${inboxDocs.length} 篇（按最近更新，最多处理 ${budget.maxDocs} 篇）`,
        "docId | 标题 | 更新时间 | 类型 | 人工标签 | AI 标签 | 摘要",
        ...inboxDocs.map((d) => {
          const aiTags = parseTags(d.aiTags).join(",") || "—";
          const tags = parseTags(d.tags).join(",") || "—";
          const summary = d.summary ? d.summary.replace(/\s+/g, " ").slice(0, 120) : "（暂无摘要）";
          return `${d.id} | ${d.title} | ${d.updatedAt.toISOString().slice(0, 10)} | ${
            d.docKind || "未分类"
          } | ${tags} | ${aiTags} | ${summary}`;
        }),
      );
    }

    lines.push("", ...folderLines(folderRows));
    return { docs: inboxDocs.length, text: lines.join("\n") };
  }

  if (kind === "lint_audit") {
    // 文档体检：规则全部在这里跑完（确定性，不花 token），模型只负责写报告与开药。
    // 范围收窄到"有写权限"的文档——修复提案只能落在这些文档上。
    const docs = await prisma.document.findMany({
      where: {
        AND: [
          docVisibleWhere(visibility, "edit"),
          ...(scope.folderId ? [{ folderId: scope.folderId }] : []),
          ...(scope.docIds?.length ? [{ id: { in: scope.docIds } }] : []),
        ],
      },
      orderBy: { updatedAt: "desc" },
      take: budget.maxDocs,
      select: {
        id: true,
        title: true,
        ownerId: true,
        inbox: true,
        docKind: true,
        tags: true,
        sourceConversationId: true,
        sourceMessageIds: true,
        sourceDocIds: true,
        semanticsStatus: true,
        semanticsHash: true,
        content: true,
        shareId: true,
        publishedAt: true,
        docEmbedding: true,
      },
    });
    const ids = docs.map((d) => d.id);
    const [shares, ghostLinks, folderRows] = await Promise.all([
      ids.length
        ? prisma.documentShare.findMany({
            where: { documentId: { in: ids } },
            select: { documentId: true },
          })
        : Promise.resolve([]),
      ids.length
        ? prisma.documentLink.findMany({
            where: { sourceId: { in: ids }, resolved: false },
            select: { sourceId: true, targetTitle: true },
          })
        : Promise.resolve([]),
      prisma.folder.findMany({
        where: { ownerId },
        select: { id: true, name: true, parentId: true },
        take: 50,
      }),
    ]);
    const sharedIds = new Set(shares.map((s) => s.documentId));
    const ghostByDoc = new Map<string, string[]>();
    for (const link of ghostLinks) {
      const list = ghostByDoc.get(link.sourceId) ?? [];
      list.push(link.targetTitle);
      ghostByDoc.set(link.sourceId, list);
    }
    // 引用失效要按**全局存在性**判定：源文档可能不在本次范围内（甚至在别的用户库里）。
    const allSourceIds = [...new Set(docs.flatMap((d) => parseTags(d.sourceDocIds)))];
    const existingIds = allSourceIds.length
      ? new Set(
          (
            await prisma.document.findMany({
              where: { id: { in: allSourceIds } },
              select: { id: true },
            })
          ).map((d) => d.id),
        )
      : new Set<string>();

    const inputs: LintDocInput[] = docs.map((d) => ({
      id: d.id,
      title: d.title,
      ownerId: d.ownerId,
      inbox: d.inbox,
      docKind: d.docKind,
      tags: parseTags(d.tags),
      sourceConversationId: d.sourceConversationId,
      sourceMessageIds: parseTags(d.sourceMessageIds),
      shared: Boolean(d.shareId && d.publishedAt) || sharedIds.has(d.id),
      semanticsStatus: d.semanticsStatus,
      semanticsHash: d.semanticsHash,
      content: d.content,
      sourceDocIds: parseTags(d.sourceDocIds),
      ghostLinkTitles: ghostByDoc.get(d.id) ?? [],
      docEmbedding: parseEmbedding(d.docEmbedding),
    }));
    const report = lintWiki(inputs, existingIds);
    const count = (kindOf: string): number =>
      report.issues.filter((i) => i.kind === kindOf).length;

    const lines: string[] = [
      `【体检问题清单】检查 ${report.checked} 篇（有写权限的文档），问题 ${report.issues.length} 项`,
      `计数：孤儿 ${count("orphan")} ｜ 语义缺失 ${count("semantic")} ｜ 引用失效 ${count(
        "dangling_source",
      )} ｜ 幽灵双链 ${count("ghost_link")} ｜ 空壳主题 ${count("empty_topic")} ｜ 重复主题 ${count(
        "duplicate_topic",
      )}`,
    ];
    if (report.issues.length === 0) {
      lines.push("没有问题。按提示词如实写「本次体检未发现问题」，不要编造问题。");
    } else {
      const SHOWN_LIMIT = 80;
      const shown = report.issues.slice(0, SHOWN_LIMIT);
      for (const issue of shown) {
        lines.push(`[${issue.kind}] ${issue.docId}《${issue.title}》：${issue.reasons.join("；")}`);
      }
      if (report.issues.length > shown.length) {
        lines.push(
          `（另有 ${report.issues.length - shown.length} 项未列出——报告里注明"仅列前 ${SHOWN_LIMIT} 项"）`,
        );
      }
    }
    lines.push("", ...folderLines(folderRows));
    return { docs: docs.length, text: lines.join("\n") };
  }

  if (kind === "daily_brief") {
    // 每日简报（方案 §6.3）：变更扫描 + 待签收 + 收件箱 + 最近对话，全部确定性查询。
    // 时间窗口默认 2 天——覆盖周末：周一早上也能看到周六日的变更（scope.sinceDays 可调）。
    const sinceDays = scope.sinceDays ?? 2;
    const since = new Date(Date.now() - sinceDays * 24 * 60 * 60 * 1000);
    const [changedDocs, pendingByKind, inboxCount, conversations] = await Promise.all([
      prisma.document.findMany({
        where: { AND: [visible, { updatedAt: { gte: since } }] },
        orderBy: { updatedAt: "desc" },
        take: budget.maxDocs,
        select: {
          id: true,
          title: true,
          summary: true,
          aiTags: true,
          tags: true,
          docKind: true,
          inbox: true,
          updatedAt: true,
        },
      }),
      prisma.agentProposal.groupBy({
        by: ["kind"],
        where: { ownerId, status: "pending" },
        _count: { _all: true },
      }),
      prisma.document.count({ where: { AND: [visible, { inbox: true }] } }),
      prisma.conversation.findMany({
        where: { ownerId },
        orderBy: { updatedAt: "desc" },
        take: 5,
        select: { title: true, updatedAt: true },
      }),
    ]);

    const pendingTotal = pendingByKind.reduce((sum, row) => sum + row._count._all, 0);
    // 日期由服务端注入：模型不知道"今天"是哪天，不注入就会把标题日期写错
    // （A3 冒烟实测：空库日模型把标题写成了昨天）。
    const now = new Date();
    const todayLabel = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
      now.getDate(),
    ).padStart(2, "0")}`;
    const lines: string[] = [
      `【今日简报素材】今天：${todayLabel}（标题日期就用它）；窗口：近 ${sinceDays} 天（自 ${since
        .toISOString()
        .slice(0, 10)} 起）`,
    ];
    if (changedDocs.length === 0) {
      lines.push(
        "变更文档：0 篇——素材为空时正文如实写「今天没有新的上下文」，不要编造任何文档或问题。",
      );
    } else {
      lines.push(
        `变更文档：${changedDocs.length} 篇（按最近更新）`,
        "docId | 标题 | 更新时间 | 类型 | 人工标签 | AI 标签 | 摘要",
        ...changedDocs.map((d) => {
          const tags = parseTags(d.tags).join(",") || "—";
          const aiTags = parseTags(d.aiTags).join(",") || "—";
          const summary = d.summary
            ? d.summary.replace(/\s+/g, " ").slice(0, 120)
            : "（暂无摘要）";
          return `${d.id} | ${d.title} | ${d.updatedAt.toISOString().slice(0, 10)} | ${
            d.docKind || "未分类"
          }${d.inbox ? "（草稿）" : ""} | ${tags} | ${aiTags} | ${summary}`;
        }),
      );
    }
    lines.push(
      "",
      pendingTotal === 0
        ? "待签收提案：0 条"
        : `待签收提案：${pendingTotal} 条（${pendingByKind
            .map((row) => `${row.kind}=${row._count._all}`)
            .join(" ")}）`,
      `收件箱草稿：${inboxCount} 篇`,
    );
    if (conversations.length > 0) {
      lines.push(
        `最近对话：${conversations
          .map((c) => `《${c.title}》（${c.updatedAt.toISOString().slice(0, 10)}）`)
          .join(" / ")}`,
      );
    }
    return { docs: changedDocs.length, text: lines.join("\n") };
  }

  if (kind === "wiki_compile") {
    // 主题页编译（A4）：标签聚类是确定性的，全部在预计算里做完（不花 token）；
    // 模型只负责选簇、精读、写主题页。范围只收正式文档——草稿尚未定型，不宜编译。
    const docs = await prisma.document.findMany({
      where: {
        AND: [
          visible,
          { inbox: false },
          ...(scope.folderId ? [{ folderId: scope.folderId }] : []),
          ...(scope.docIds?.length ? [{ id: { in: scope.docIds } }] : []),
        ],
      },
      orderBy: { updatedAt: "desc" },
      take: 200,
      select: {
        id: true,
        title: true,
        tags: true,
        aiTags: true,
        summary: true,
        updatedAt: true,
      },
    });
    const syntheses = await prisma.document.findMany({
      where: { AND: [visible, { docKind: "synthesis" }] },
      orderBy: { updatedAt: "desc" },
      take: 10,
      select: { id: true, title: true, sourceDocIds: true },
    });
    const clusterDocs: ClusterDoc[] = docs.map((d) => ({
      id: d.id,
      title: d.title,
      // 人工标签优先在前；AI 标签补充召回（同义短词两边都算）。
      tags: [...parseTags(d.tags), ...parseTags(d.aiTags)],
      summary: d.summary ?? undefined,
      updatedAt: d.updatedAt.getTime(),
    }));
    const clusters = clusterByTags(clusterDocs);

    const lines: string[] = [];
    if (clusters.length === 0) {
      lines.push(
        `【主题页编译素材】可见的正式文档 ${docs.length} 篇，但同主题文档不足 3 篇——没有可编译的候选簇。` +
          "直接 finish_task 如实说明，不要硬凑主题页。",
      );
    } else {
      lines.push(
        `【主题页编译素材】候选主题簇 ${clusters.length} 个（按同主题文档数降序，每簇最多列 10 篇）：`,
      );
      for (const cluster of clusters) {
        lines.push(
          "",
          `◆ 主题「${cluster.tag}」（${cluster.docs.length} 篇）`,
          ...cluster.docs.map((d) => {
            const summary = d.summary
              ? d.summary.replace(/\s+/g, " ").slice(0, 100)
              : "（暂无摘要）";
            const date = new Date(d.updatedAt ?? 0).toISOString().slice(0, 10);
            return `- ${d.id} | ${d.title} | ${date} | ${summary}`;
          }),
        );
      }
    }
    lines.push("");
    if (syntheses.length === 0) {
      lines.push("【已有主题页】无——没有可并入的主题页，走 propose_new_doc（docKind=synthesis）。");
    } else {
      lines.push(
        "【已有主题页】（若覆盖本簇，用 propose_edit 并入并保留人工结论；否则走 propose_new_doc）",
        ...syntheses.map(
          (s) => `- ${s.id} | ${s.title} | 来源 ${parseTags(s.sourceDocIds).length} 篇`,
        ),
      );
    }
    lines.push(
      "",
      `预算：最多 ${budget.maxSteps} 步 / ${budget.maxTokens} token；` +
        "编译不完整个簇时，先把已读部分写成标注覆盖范围的主题页，summary 里标「部分完成：待续主题 X」。",
    );
    return { docs: docs.length, text: lines.join("\n") };
  }

  const [total, inbox] = await Promise.all([
    prisma.document.count({
      where: { AND: [visible, ...(scope.inboxOnly ? [{ inbox: true }] : [])] },
    }),
    prisma.document.count({ where: { AND: [visible, { inbox: true }] } }),
  ]);
  const lines = [`可见文档总数：${total}`, `其中收件箱草稿：${inbox}`];
  if (scope.tag) lines.push(`作用域标签：${scope.tag}`);
  if (scope.folderId) lines.push(`作用域目录：${scope.folderId}`);
  return { docs: total, text: lines.join("\n") };
}

/** 目录清单（propose_move 的 folderId 只能从这里选；两条预计算路径共用）。 */
function folderLines(
  folderRows: ReadonlyArray<{ id: string; name: string; parentId: string | null }>,
): string[] {
  if (folderRows.length === 0) {
    return ["【可选目录】库里还没有目录；不要提移动提案（除非建议移回根目录 null）。"];
  }
  const byId = new Map(folderRows.map((f) => [f.id, f]));
  const pathOf = (id: string): string => {
    const parts: string[] = [];
    const seen = new Set<string>();
    let cursor = byId.get(id);
    while (cursor && !seen.has(cursor.id)) {
      seen.add(cursor.id);
      parts.unshift(cursor.name);
      cursor = cursor.parentId ? byId.get(cursor.parentId) : undefined;
    }
    return parts.join("/");
  };
  return [
    "【可选目录】（propose_move 的 folderId 只能从此清单选；移回根目录传 null）",
    ...folderRows.map((f) => `${f.id} | ${pathOf(f.id)}`),
  ];
}

/** 草稿行的 JSON 数组列（tags / aiTags / sourceDocIds）安全解析。 */
function parseTags(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** 代表向量列（docEmbedding）安全解析；坏了返回 null（重复判定退回仅标题）。 */
function parseEmbedding(raw: string | null): number[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every((x) => typeof x === "number")
      ? (parsed as number[])
      : null;
  } catch {
    return null;
  }
}
