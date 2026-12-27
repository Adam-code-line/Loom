import { prisma } from "@/lib/db";
import { parseStringArray } from "@/lib/db-mappers";
import { docVisibleWhere, loadVisibility } from "@/lib/documents/access";
import { loadSourceDocIdsMap, resolveSourceDocIds } from "@/lib/documents/sources";
import { loadUncaptionedImageCounts } from "@/lib/media/gallery";
import { MAX_FULL_READ_DOCS } from "@/lib/documents/read";
import { lintWiki, LINT_ISSUE_KINDS, LINT_ISSUE_KIND_LABELS } from "@/lib/wiki/lint";
import type { LintDocInput, LintReport } from "@/lib/wiki/lint";
import { applyLowRiskIssueFixes } from "@/lib/wiki/issue-fix";
import { syncWikiIssues } from "@/lib/wiki/issues";
import { toDetectedIssues } from "@/lib/wiki/issues-pure";
import { buildWikiStructureView, structureNodeMap } from "@/lib/wiki/index-structure";
import { WIKI_STRUCTURE_PROPOSAL_LIMITS } from "@/lib/wiki/limits";
import { loadWikiIndexTree } from "@/lib/wiki/load-index-tree";
import { clusterByTags, MAX_CLUSTERS, MIN_CLUSTER_DOCS, type ClusterDoc } from "@/lib/wiki/clustering";
import { rowsToTopicCandidates } from "@/lib/wiki/topic-guard";
import {
  effectiveSources,
  planClusterAction,
  type ClusterPlan,
  type TopicCandidate,
} from "@/lib/wiki/topic-duplication";
import {
  AGENT_WRITABLE_DOC_KINDS,
  formalDocWhere,
  mergedDocWhere,
  TOPIC_DOC_KIND,
} from "@/lib/documents/taxonomy";

import { BRIEF_WINDOW_DAYS } from "./brief-gate";
import { scopeFilters } from "./scope";
import { parseProposalPayload, type NewDocPayload } from "./proposals";
import type { TaskBudget, TaskKind, TaskScope } from "./types";

/**
 * 任务预计算（确定性、不花 token，B0 从 runner.ts 抽出）。
 *
 * 每个 kind 一段确定性查询，把"模型需要的事实"整理成提示词素材：
 * 收件箱清单 / 体检报告骨架 / 简报骨架 / 主题簇。规则能在代码里跑完的，
 * 绝不交给模型重算——这是控制成本与失败面的地基（优化建议 §5.2）。
 *
 * 作用域统一走 scope.ts 的 scopeFilters：tag / folderId / docIds / sinceDays
 * 在所有分支都生效，不再有"只有某个 kind 认 tag"的漂移。
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/** 预计算结果：涉及的文档数与进提示词的素材文本。 */
export interface PrecomputeResult {
  docs: number;
  text: string;
  /**
   * 确定性报告骨架（B4）。lint_audit / daily_brief 由代码直接生成完整报告，
   * LLM 只需在骨架上补总评与建议——没有工具能力的模型也能产出可用提案。
   */
  report?: DeterministicReport;
}

/** 报告骨架：可直接落成一条 new_doc 提案的结构化产物。 */
export interface DeterministicReport {
  title: string;
  content: string;
  tags: string[];
  docKind: (typeof AGENT_WRITABLE_DOC_KINDS)[number];
  sourceDocIds: string[];
  rationale: string;
}

export async function precompute(
  ownerId: string,
  scope: TaskScope,
  kind: TaskKind,
  budget: TaskBudget,
  options?: { taskId?: string | null },
): Promise<PrecomputeResult> {
  const visibility = await loadVisibility(ownerId);
  const visible = docVisibleWhere(visibility, "view");

  if (kind === "inbox_triage") {
    // 收件箱整理：草稿清单 + 目录清单（模型没工具查目录，folderId 从这里选）。
    const [inboxDocs, folderRows] = await Promise.all([
      prisma.document.findMany({
        where: { AND: [visible, { inbox: true }, ...scopeFilters(scope)] },
        orderBy: { updatedAt: "desc" },
        take: budget.scanLimit,
        select: {
          id: true,
          title: true,
          summary: true,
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
        "【收件箱清单】收件箱里没有符合条件的草稿（inbox=0 或作用域内没有）。没有可整理的内容：直接 finish_task 如实说明，不要编造提案。",
      );
    } else {
      lines.push(
        `【收件箱清单】共 ${inboxDocs.length} 篇（按最近更新，最多处理 ${budget.scanLimit} 篇）`,
        "docId | 标题 | 更新时间 | 类型 | 标签 | 摘要",
        ...inboxDocs.map((d) => {
          const tags = parseStringArray(d.tags).join(",") || "—";
          const summary = d.summary ? d.summary.replace(/\s+/g, " ").slice(0, 120) : "（暂无摘要）";
          return `${d.id} | ${d.title} | ${d.updatedAt.toISOString().slice(0, 10)} | ${
            d.docKind || "未分类"
          } | ${tags} | ${summary}`;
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
      // 被并页（重定向）不参与体检：它已经是同一批素材的第二种写法，
      // 再扫一遍会让「重复主题页」问题在合并后又冒出来（合并方案 §4.4/§4.5）。
      where: {
        AND: [docVisibleWhere(visibility, "edit"), mergedDocWhere(), ...scopeFilters(scope)],
      },
      orderBy: { updatedAt: "desc" },
      take: budget.scanLimit,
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
        derivedHash: true,
        content: true,
        shareId: true,
        publishedAt: true,
        docEmbedding: true,
      },
    });
    const ids = docs.map((d) => d.id);
    // 来源读路径以关系表为准（R2），缺失回落 JSON：体检的"引用失效"与
    // "空壳主题页"判定都吃同一份解析结果，不再扫 JSON 列。
    const sourceMap = await loadSourceDocIdsMap(ids);
    const sourcesOf = (d: { id: string; sourceDocIds: string }): string[] =>
      resolveSourceDocIds(parseStringArray(d.sourceDocIds), sourceMap.get(d.id));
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
    const allSourceIds = [...new Set(docs.flatMap((d) => sourcesOf(d)))];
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

    // P3：体检的「图片缺描述」输入（正式附图张数 / 缺描述张数），一次批量取。
    // 带上来源文档：主题页按来源汇总，来源可能不在本次体检的 docs 范围内。
    const imageStats = await loadUncaptionedImageCounts(ownerId, [...ids, ...allSourceIds]);
    const inputs: LintDocInput[] = docs.map((d) => ({
      id: d.id,
      title: d.title,
      ownerId: d.ownerId,
      inbox: d.inbox,
      docKind: d.docKind,
      tags: parseStringArray(d.tags),
      sourceConversationId: d.sourceConversationId,
      sourceMessageIds: parseStringArray(d.sourceMessageIds),
      shared: Boolean(d.shareId && d.publishedAt) || sharedIds.has(d.id),
      semanticsStatus: d.semanticsStatus,
      semanticsHash: d.semanticsHash,
      derivedHash: d.derivedHash,
      content: d.content,
      sourceDocIds: sourcesOf(d),
      ghostLinkTitles: ghostByDoc.get(d.id) ?? [],
      docEmbedding: parseEmbedding(d.docEmbedding),
      imageStats: imageStats.get(d.id),
    }));
    const report = lintWiki(inputs, existingIds);
    // 问题生命周期（批 3 A4）：先跑 L0 低风险修复（只是可逆元数据），
    // 再按同步计划落库——状态迁移唯一入口在 wiki/issues.ts，预计算不自己改状态。
    const detected = toDetectedIssues(report.issues);
    const fixOutcome = await applyLowRiskIssueFixes({ ownerId, issues: detected });
    const issueSync = await syncWikiIssues({
      ownerId,
      taskId: options?.taskId ?? null,
      detected,
      scannedDocIds: new Set(ids),
      fixes: fixOutcome.fixes,
    });
    // 确定性流水线（B4）：报告骨架在这里生成，模型只补总评与建议；
    // 无工具模型则直接整份采用（runner 的 deterministic 分支）。
    const deterministic = buildLintReport(report, currentDateLabel());
    const tierCounts = { L0: 0, L1: 0, L2: 0 };
    for (const issue of detected) tierCounts[issue.tier] += 1;
    const lines: string[] = [
      `【体检报告骨架】检查 ${report.checked} 篇（有写权限的文档），问题 ${report.issues.length} 项`,
      "（骨架由服务端确定性生成——统计与问题清单可直接采用；你补一句话总评与「建议下一步」，再用 propose_new_doc 落成《体检报告》。）",
      "",
      deterministic.content,
    ];
    lines.push(
      "",
      `【问题生命周期】L0 可自动修复 ${tierCounts.L0} 项（本次已修 ${issueSync.fixed} 项）｜` +
        `L1 需签收提案 ${tierCounts.L1} 项｜L2 只记录 ${tierCounts.L2} 项。` +
        "完整清单在 /docs/wiki/issues；L0 只碰可逆元数据（归位可整批撤销），正文仍只产提案。",
    );
    lines.push("", ...folderLines(folderRows));
    lines.push(
      "",
      `预算：最多 ${budget.maxSteps} 步 / 累计计费 token 预算 ${budget.maxTokens}` +
        "（每步重发的输入+输出都会计入，缓存命中按折扣折算；达到水位会提醒收尾）；" +
        `第一步先 propose_new_doc 落报告，修复提案宁少勿滥，最多 read_doc 全文 ${MAX_FULL_READ_DOCS} 篇。`,
    );
    return { docs: docs.length, text: lines.join("\n"), report: deterministic };
  }

  if (kind === "daily_brief") {
    // 每日简报（方案 §6.3）：变更扫描 + 待签收 + 收件箱 + 最近对话，全部确定性查询。
    // 时间窗口默认 2 天——覆盖周末：周一早上也能看到周六日的变更（scope.sinceDays 可调）。
    // 默认值与成本闸同源（BRIEF_WINDOW_DAYS），改窗口只改一处。
    const sinceDays = scope.sinceDays ?? BRIEF_WINDOW_DAYS;
    const since = new Date(Date.now() - sinceDays * DAY_MS);
    const [changedDocs, pendingByKind, inboxCount, conversations] = await Promise.all([
      prisma.document.findMany({
        where: {
          AND: [visible, ...scopeFilters(scope), { updatedAt: { gte: since } }],
        },
        orderBy: { updatedAt: "desc" },
        take: budget.scanLimit,
        select: {
          id: true,
          title: true,
          summary: true,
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
    const todayLabel = currentDateLabel();
    // 确定性流水线（B4）：简报骨架（含空态）在这里生成；LLM 只补总评与建议。
    const deterministic = buildBriefReport({
      date: todayLabel,
      sinceDays,
      changedDocs,
      pendingTotal,
      inboxCount,
      conversations,
    });
    const lines: string[] = [
      `【今日简报骨架】今天：${todayLabel}（标题日期就用它）；窗口：近 ${sinceDays} 天（自 ${since
        .toISOString()
        .slice(0, 10)} 起）`,
      "（骨架由服务端确定性生成——变更与待办清单可直接采用；你补总评与建议，再用 propose_new_doc 落成《今日上下文》。）",
      "",
      deterministic.content,
    ];
    return { docs: changedDocs.length, text: lines.join("\n"), report: deterministic };
  }

  if (kind === "wiki_compile") {
    // 主题页编译（A4）：标签聚类是确定性的，全部在预计算里做完（不花 token）；
    // 模型只负责选簇、精读、写主题页。范围只收正式文档——草稿尚未定型，不宜编译。
    // 素材必须是"干净的同主题文档"：索引页 / 其他主题页 / 每日简报都是派生内容，
    // 一旦进簇就会被子模型当成来源引用（曾出现《今日上下文》被写成主题页来源）。
    // 过滤口径统一走 `formalDocWhere`——各层各写一遍已经漂移过一次（首页漏排简报）。
    const docs = await prisma.document.findMany({
      where: {
        AND: [
          visible,
          formalDocWhere(),
          ...scopeFilters(scope),
        ],
      },
      orderBy: { updatedAt: "desc" },
      take: budget.scanLimit,
      select: {
        id: true,
        title: true,
        tags: true,
        summary: true,
        updatedAt: true,
      },
    });
    // 已有主题页要带齐"覆盖判定"需要的字段：标签（辅助信号）与**有效来源**
    // （声明 ∪ 正文 [docId] 引用）。草稿一并取出：未转正的主题草稿也要参与判定，
    // 否则「先有草稿、后编译」会再产一篇重复页。
    const topicRows = await prisma.document.findMany({
      // 被并页（重定向）不参与覆盖判定：把它当候选会让「已合并」永远覆盖新簇。
      where: { AND: [visible, { docKind: TOPIC_DOC_KIND, ...mergedDocWhere() }] },
      orderBy: { updatedAt: "desc" },
      take: budget.scanLimit,
      select: {
        id: true,
        title: true,
        docKind: true,
        inbox: true,
        tags: true,
        sourceDocIds: true,
        content: true,
      },
    });
    // 待签收的 new_doc 提案 = 准主题页（方案 §三-3）：不参与判定就会出现
    // 「预计算时提案还没签收 → 判无覆盖 → 又建一篇」。只认 docKind=synthesis，
    // 简报 / 体检报告的 sourceDocIds 是「当天变更文档」，拿来判覆盖会天天误判。
    const pendingTopicProposals = await prisma.agentProposal.findMany({
      where: { ownerId, status: "pending", kind: "new_doc" },
      select: { id: true, payload: true },
    });
    const proposalCandidates: TopicCandidate[] = [];
    for (const row of pendingTopicProposals) {
      const payload = parseProposalPayload("new_doc", row.payload) as NewDocPayload | null;
      if (!payload || payload.docKind !== TOPIC_DOC_KIND) continue;
      proposalCandidates.push({
        id: row.id,
        title: payload.title,
        kind: "proposal",
        sources: effectiveSources({
          sourceDocIds: payload.sourceDocIds,
          content: payload.content,
        }),
        tags: payload.tags,
      });
    }
    const clusterDocs: ClusterDoc[] = docs.map((d) => ({
      id: d.id,
      title: d.title,
      // 有效标签（人工 ∪ AI 自动采用）。
      tags: parseStringArray(d.tags),
      summary: d.summary ?? undefined,
      updatedAt: d.updatedAt.getTime(),
    }));
    const clusters = clusterByTags(clusterDocs);
    // 判定用**全量成员**：素材只展示 10 篇（MAX_DOCS_PER_CLUSTER），但覆盖率必须
    // 按整个簇算，否则大簇的覆盖会被系统性低估、错判成「无覆盖」。
    const fullClusters = clusterByTags(
      clusterDocs,
      MIN_CLUSTER_DOCS,
      MAX_CLUSTERS,
      Number.MAX_SAFE_INTEGER,
    );
    const fullByTag = new Map(fullClusters.map((cluster) => [cluster.tag, cluster.docs]));
    // 覆盖判定候选：正式主题页 + 待签收提案 + 未转正草稿（同一份有效来源口径）。
    const topicCandidates = rowsToTopicCandidates(topicRows);
    const pages = topicCandidates.filter((candidate) => candidate.kind === "page");
    const drafts = topicCandidates.filter((candidate) => candidate.kind === "draft");
    const coverageCandidates = [...pages, ...proposalCandidates, ...drafts];

    const lines: string[] = [];
    if (clusters.length === 0) {
      lines.push(
        scope.inboxOnly
          ? "【主题页编译素材】作用域限定收件箱草稿，但草稿尚未定稿、不参与主题编译——没有可编译的候选文档。" +
              "直接 finish_task 如实说明，不要硬凑主题页。"
          : `【主题页编译素材】可见的正式文档 ${docs.length} 篇，但同主题文档不足 3 篇——没有可编译的候选簇。` +
              "直接 finish_task 如实说明，不要硬凑主题页。",
      );
    } else {
      lines.push(
        `【主题页编译素材】候选主题簇 ${clusters.length} 个（按同主题文档数降序，每簇最多列 10 篇）：`,
      );
      for (const cluster of clusters) {
        const full = fullByTag.get(cluster.tag) ?? cluster.docs;
        const clusterIds = full.map((doc) => doc.id);
        const plan = planClusterAction(clusterIds, coverageCandidates, cluster.tag);
        lines.push(
          "",
          `◆ 主题「${cluster.tag}」（${full.length} 篇，下列只展示最近 ${cluster.docs.length} 篇）`,
          ...clusterActionLines(plan, clusterIds.length),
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
    if (pages.length === 0) {
      lines.push("【已有主题页】无——没有可并入的主题页，走 propose_new_doc（docKind=synthesis）。");
    } else {
      lines.push(
        "【已有主题页】（覆盖结论已写在上方各簇里：命中页/提案的簇只能并入，不要新建重复页）",
        ...pages.map((page) => `- ${page.id} | ${page.title} | 来源 ${page.sources.length} 篇`),
      );
    }
    if (drafts.length > 0) {
      lines.push(
        "",
        `【未转正主题草稿】${drafts.length} 篇（签收/转正前不算正式覆盖，但同源时不要另建新页）：`,
        ...drafts.slice(0, 5).map((draft) => `- ${draft.id} | 《${draft.title}》 | 来源 ${draft.sources.length} 篇`),
      );
    }
    if (proposalCandidates.length > 0) {
      lines.push(
        "",
        `【待签收主题提案】${proposalCandidates.length} 条（命中同源簇时以「等待签收」为结论，不要新建）：`,
        ...proposalCandidates
          .slice(0, 5)
          .map((proposal) => `- ${proposal.id} | 《${proposal.title}》 | 来源 ${proposal.sources.length} 篇`),
      );
    }
    lines.push(
      "",
      `预算：最多 ${budget.maxSteps} 步 / 累计计费 token 预算 ${budget.maxTokens}；` +
        "编译不完整个簇时，先把已读部分写成标注覆盖范围的主题页，summary 里标「部分完成：待续主题 X」。",
    );
    return { docs: docs.length, text: lines.join("\n") };
  }

  if (kind === "wiki_organize") {
    // 索引结构整理（P3）：树是确定性的，一次读模型全量给出，模型只做"放哪里"的判断。
    // 素材必须带 locked：锁定的节点提案会被跳过，提前标出来能省掉无效动作。
    const tree = await loadWikiIndexTree(ownerId);
    const view = buildWikiStructureView(tree);
    const map = structureNodeMap(view);
    const indexNodes = [...map.values()].filter((node) => node.kind === "index");
    const pathOf = (id: string): string => (view.pathById[id] ?? []).join(" / ");
    const lines: string[] = [
      `【索引结构素材】索引 ${view.stats.indexCount} 个 / 主题 ${view.stats.topicCount} 个` +
        `（未归入 ${view.stats.unplacedTopicCount} 个）`,
    ];
    if (indexNodes.length === 0) {
      lines.push(
        "【索引清单】还没有任何索引。整理的第一步就是建索引：如果未归入主题里有成簇的主题，" +
          `用 creates 建少量索引（每簇 ≥ ${WIKI_STRUCTURE_PROPOSAL_LIMITS.candidateMinTopics} 篇才值得单开）。`,
      );
    } else {
      lines.push(
        "【索引清单】id | 路径 | 直属主题数 | 后代主题数 | 锁定",
        ...indexNodes.map(
          (node) =>
            `${node.id} | ${pathOf(node.id) || node.title} | ${node.count} | ${node.totalCount} | ${
              node.locked ? "已锁定" : "—"
            }`,
        ),
      );
    }

    lines.push("");
    if (view.unplaced.length === 0) {
      lines.push("【未归入主题】没有未归入的主题——只需要检查是否有明显放错层级的节点。");
    } else {
      lines.push(
        `【未归入主题】共 ${view.unplaced.length} 个（按现有顺序，最多处理 ${budget.scanLimit} 个）：`,
        "id | 标题 | 来源数",
        ...view.unplaced
          .slice(0, budget.scanLimit)
          .map((node) => `${node.id} | ${node.title} | ${node.count}`),
      );
      lines.push(
        `建议：未归入主题达到 ${WIKI_STRUCTURE_PROPOSAL_LIMITS.candidateMinTopics} 篇且语义成簇时，` +
          "才考虑用 creates 建一个新索引；否则只做 moves（放进已有索引）。",
      );
    }

    lines.push(
      "",
      `上限：moves ≤ ${WIKI_STRUCTURE_PROPOSAL_LIMITS.maxMoves}、creates ≤ ${WIKI_STRUCTURE_PROPOSAL_LIMITS.maxCreates}；` +
        "locked 节点不要动；没有值得改的就如实说明并 finish_task。",
    );
    return { docs: view.stats.topicCount, text: lines.join("\n") };
  }

  if (kind === "custom") {
    // custom：给出可见规模 + 作用域提示（作用域过滤统一走 scopeFilters，含 inboxOnly）。
    const filters = scopeFilters(scope);
    const [total, inbox] = await Promise.all([
      prisma.document.count({ where: { AND: [visible, ...filters] } }),
      prisma.document.count({ where: { AND: [visible, { inbox: true }] } }),
    ]);
    const lines = [`可见文档总数：${total}`, `其中收件箱草稿：${inbox}`];
    if (scope.tag) lines.push(`作用域标签：${scope.tag}`);
    if (scope.folderId) lines.push(`作用域文件夹：${scope.folderId}`);
    return { docs: total, text: lines.join("\n") };
  }

  // 编译期穷尽检查：TASK_KINDS 新增 kind 但没补预计算分支时这里会报类型错误。
  const unreachable: never = kind;
  throw new Error(`未实现预计算的 kind：${String(unreachable)}`);
}

/** 本地日期标签（服务端时区；报告标题用）。 */
function currentDateLabel(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(
    now.getDate(),
  ).padStart(2, "0")}`;
}

/**
 * 体检报告骨架（B4）：六类问题的统计表 + 按类型分组的问题清单。
 * 纯确定性，不花 token；无工具模型直接采用，有工具模型在此基础上补总评/建议。
 */
export function buildLintReport(report: LintReport, date: string): DeterministicReport {
  const kinds = LINT_ISSUE_KINDS;
  const countOf = (kind: string): number =>
    report.issues.filter((issue) => issue.kind === kind).length;
  const lines: string[] = [
    `# 体检报告 ${date}`,
    "",
    `一句话总评：本次体检检查 ${report.checked} 篇文档，发现 ${report.issues.length} 项问题。`,
    "",
    "## 统计",
    "",
    "| 问题类型 | 数量 |",
    "| --- | --- |",
    ...kinds.map((kind) => `| ${LINT_ISSUE_KIND_LABELS[kind]} | ${countOf(kind)} |`),
    "",
  ];
  if (report.issues.length === 0) {
    lines.push("## 问题清单", "", "本次体检未发现问题。");
  } else {
    lines.push("## 问题清单", "");
    // 总条数封顶 80（与旧素材同一上限），避免报告骨架把任务预算烧在清单上。
    const SHOWN_LIMIT = 80;
    let shown = 0;
    for (const kind of kinds) {
      const list = report.issues.filter((issue) => issue.kind === kind);
      if (list.length === 0) continue;
      lines.push(`### ${LINT_ISSUE_KIND_LABELS[kind]}（${list.length}）`, "");
      const remaining = SHOWN_LIMIT - shown;
      if (remaining <= 0) {
        lines.push(`- …本类其余 ${list.length} 项未列出`);
        lines.push("");
        continue;
      }
      const take = list.slice(0, remaining);
      for (const issue of take) {
        lines.push(`- 《${issue.title}》（${issue.docId}）：${issue.reasons.join("；")}`);
      }
      shown += take.length;
      if (list.length > take.length) {
        lines.push(`- …另有 ${list.length - take.length} 项未列出`);
      }
      lines.push("");
    }
  }
  lines.push(
    "## 建议下一步",
    "",
    "- 先处理引用失效与幽灵双链：断链会影响检索与导航。",
    "- 缺失互链用 propose_links 补「## 相关主题」，不要直接改正文。",
    "- 疑似矛盾需人工对照两处说法：用 propose_edit 给其中一处标「待确认」，不要自行裁决。",
    "- 主题页结构缺失用 propose_edit 补齐缺失小节；索引页人工编辑只提示，不自动覆盖。",
    "- 语义过期不归 Agent 修，重新生成即可。",
    "- 其余问题可按问题类型分批处理。",
  );
  return {
    title: `体检报告 ${date}`,
    content: lines.join("\n"),
    tags: ["体检"],
    docKind: "analysis",
    sourceDocIds: [...new Set(report.issues.map((issue) => issue.docId))].slice(0, 20),
    rationale: "服务端确定性生成的体检报告骨架（统计与问题清单已就绪）",
  };
}

export interface BriefChangedDoc {
  id: string;
  title: string;
  summary: string | null;
  updatedAt: Date;
}

export interface BriefConversation {
  title: string;
  updatedAt: Date;
}

/**
 * 每日简报骨架（B4）：变更清单 / 待决问题 / 建议动作 / 相关文档。
 * 空态也由代码写死（"今天没有新的上下文"），模型只补总评与建议。
 */
export function buildBriefReport(input: {
  date: string;
  sinceDays: number;
  changedDocs: readonly BriefChangedDoc[];
  pendingTotal: number;
  inboxCount: number;
  conversations: readonly BriefConversation[];
}): DeterministicReport {
  const { date, sinceDays, changedDocs, pendingTotal, inboxCount, conversations } = input;
  const lines: string[] = [`# 今日上下文 ${date}`, ""];
  const empty = changedDocs.length === 0 && pendingTotal === 0 && inboxCount === 0;
  if (empty) {
    lines.push(
      `今天没有新的上下文：近 ${sinceDays} 天没有文档变更，也没有待签收提案或收件箱草稿。`,
    );
  } else {
    lines.push("## 今天值得关注", "");
    if (changedDocs.length === 0) {
      lines.push(`- 近 ${sinceDays} 天没有文档变更。`);
    } else {
      for (const doc of changedDocs.slice(0, 10)) {
        const summary = doc.summary
          ? doc.summary.replace(/\s+/g, " ").slice(0, 100)
          : "（暂无摘要）";
        lines.push(`- 《${doc.title}》（${doc.id}）：${summary}`);
      }
    }

    lines.push("", "## 待决问题", "");
    const pendingItems: string[] = [];
    if (pendingTotal > 0) pendingItems.push(`${pendingTotal} 条 Agent 提案待签收。`);
    if (inboxCount > 0) pendingItems.push(`收件箱还有 ${inboxCount} 篇草稿待整理。`);
    if (pendingItems.length === 0) {
      lines.push("- 暂无待决问题。");
    } else {
      for (const item of pendingItems) lines.push(`- ${item}`);
    }

    lines.push("", "## 建议动作", "");
    const actions: string[] = [];
    if (pendingTotal > 0) actions.push("去工作台签收提案（签收后才写进文档库）");
    if (inboxCount > 0) actions.push("交给收件箱整理，为草稿建议标签与文件夹");
    if (changedDocs.length > 0) actions.push("挑一篇变更文档精读，确认最新结论");
    if (actions.length === 0) actions.push("保持现状，今天没有必须处理的项");
    for (const action of actions.slice(0, 3)) lines.push(`- ${action}`);

    lines.push("", "## 相关文档", "");
    if (changedDocs.length === 0) {
      lines.push("- 近窗口内没有变更文档。");
    } else {
      for (const doc of changedDocs.slice(0, 10)) lines.push(`- 《${doc.title}》（${doc.id}）`);
    }
  }
  if (conversations.length > 0) {
    lines.push("", "## 最近对话", "");
    for (const conv of conversations) {
      lines.push(`- 《${conv.title}》（${conv.updatedAt.toISOString().slice(0, 10)}）`);
    }
  }
  return {
    title: `今日上下文 ${date}`,
    content: lines.join("\n"),
    tags: ["简报"],
    docKind: "brief",
    sourceDocIds: [...new Set(changedDocs.map((doc) => doc.id))].slice(0, 20),
    rationale: "服务端确定性生成的每日简报骨架（变更与待办已就绪）",
  };
}

/** 目录清单（propose_move 的 folderId 只能从这里选；多条预计算路径共用）。 */
function folderLines(
  folderRows: ReadonlyArray<{ id: string; name: string; parentId: string | null }>,
): string[] {
  if (folderRows.length === 0) {
    return ["【可选文件夹】库里还没有文件夹；不要提移动提案（除非建议移回顶层 null）。"];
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
    "【可选文件夹】（propose_move 的 folderId 只能从此清单选；移回顶层传 null）",
    ...folderRows.map((f) => `${f.id} | ${pathOf(f.id)}`),
  ];
}

/**
 * 单个簇的覆盖结论（渲染层，纯函数）。
 *
 * 结论由 `wiki/topic-duplication.ts` 的 `planClusterAction` 算好，这里只负责
 * 把它写成模型必须照做的素材文案——「禁止新建」是硬提示，不依赖模型自觉；
 * 真正的硬闸在签收 / 转正 / 对话整理三个落库入口。
 */
function clusterActionLines(plan: ClusterPlan, clusterSize: number): string[] {
  const target = plan.target;
  const lines: string[] = [];
  if (!target) {
    lines.push("  覆盖：没有主题页 / 待签收提案 / 草稿命中本簇来源 → 只能 propose_new_doc（docKind=synthesis）。");
  } else if (plan.action === "covered") {
    lines.push(
      `  覆盖：与《${target.title}》(${target.id}) 来源完全一致（${plan.overlap}/${clusterSize} 篇）→ 无需动作。`,
    );
  } else if (plan.action === "pending") {
    const kindLabel = target.kind === "proposal" ? "待签收提案" : "未转正草稿";
    lines.push(
      `  覆盖：与${kindLabel}《${target.title}》(${target.id}) 来源重合 ${Math.round(plan.containment * 100)}%` +
        `（${plan.overlap}/${clusterSize} 篇，Jaccard ${plan.jaccard.toFixed(2)}）`,
      "  → 禁止 propose_new_doc 新建；等它签收 / 转正后再并入。不要把它并入别的主题页。",
    );
  } else {
    lines.push(
      `  覆盖：与《${target.title}》(${target.id}) 来源重合 ${Math.round(plan.containment * 100)}%` +
        `（${plan.overlap}/${clusterSize} 篇，Jaccard ${plan.jaccard.toFixed(2)}）`,
      "  → 禁止 propose_new_doc；只能用 propose_edit 并入该页（sourceDocIds 补上未声明文档，只增不减）。",
    );
    if (plan.missing.length > 0) {
      lines.push(`  本簇未声明 ${plan.missing.length} 篇：${plan.missing.join(", ")}`);
    }
  }
  if (plan.sameTag.length > 0) {
    lines.push(
      `  辅助：同标签页 ${plan.sameTag
        .slice(0, 3)
        .map((candidate) => `《${candidate.title}》`)
        .join(" ")}（仅提示，不改变结论）`,
    );
  }
  return lines;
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
