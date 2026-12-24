import { prisma } from "@/lib/db";
import { notifyActivity } from "@/lib/documents/activity";
import { appendSection } from "@/lib/documents/compose";
import { DOC_TAGS_MAX, normalizeTag } from "@/lib/documents/tags";
import { logEvent } from "@/lib/observability";

import { PROPOSAL_DEFS, type ProposalPayload } from "./proposal-defs";
import type { ProposalKind } from "./types";

/**
 * 提案写入路径（docs/05-对话与Agent/Agent编排方案.md §4.2/§7，A1）。
 *
 * payload schema / 风险分档 / 摘要文案在 `proposal-defs.ts`（唯一来源，按 kind 查表）；
 * 这里只保留"提案只是意图"的写路径与纯函数（mergeTags / mergeRelatedSection /
 * filterLinkSuggestions）：写 AgentProposal 行，不碰任何文档。
 */

// schema / payload 类型 / 解析 / 标签表统一从 proposal-defs 再导出（既有 import 不动）。
export * from "./proposal-defs";

/**
 * 标签归一（唯一实现在 `documents/tags.ts`：trim + 去前导 `#` + 小写）。
 * 保留同名导出，既有调用点与回归不动。
 */
export { normalizeTag };

/** 文档标签总数上限（唯一来源 `DOC_TAGS_MAX`，防止提案把 tags 灌爆）。 */
export const MAX_DOC_TAGS = DOC_TAGS_MAX;

/**
 * 合并标签：现有 ∪ add，再应用 remove（**remove 优先**——同一标签同时出现在
 * add 与 remove 时按"要移掉"处理，移除是更明确的意图）。全部归一为小写并去重。
 */
export function mergeTags(
  existing: readonly string[],
  add: readonly string[],
  remove: readonly string[],
): string[] {
  const out = new Set(existing.map(normalizeTag).filter(Boolean));
  for (const tag of add) {
    const normalized = normalizeTag(tag);
    if (normalized) out.add(normalized);
  }
  for (const tag of remove) out.delete(normalizeTag(tag));
  return [...out].slice(0, MAX_DOC_TAGS);
}

/** 相关主题段的固定标题（link_suggestions 的落点，方案 §7.2）。 */
export const RELATED_HEADING = "## 相关主题";

/**
 * 把链接子弹并入「## 相关主题」段（link_suggestions 接受路径的纯逻辑）：
 *   - 正文任何位置已出现 `[[标题]]` 的跳过（重复签收 / 人工已链过）；
 *   - 已有该段落 → 新子弹插到该段末尾（下一个标题之前），不另起一段；
 *   - 没有 → 追加完整段落。
 * 返回 null = 全部链接都已在正文里（调用方据此标 stale，不写空改动）。
 */
export function mergeRelatedSection(
  content: string,
  links: readonly { targetTitle: string; reason: string }[],
): string | null {
  const seen = new Set<string>();
  const fresh: { title: string; reason: string }[] = [];
  for (const link of links) {
    const title = link.targetTitle.replace(/\s+/g, " ").trim();
    if (!title || seen.has(title)) continue;
    seen.add(title);
    if (content.includes(`[[${title}]]`)) continue;
    fresh.push({ title, reason: link.reason.trim() });
  }
  if (fresh.length === 0) return null;

  const bullets = fresh
    .map((link) => (link.reason ? `- [[${link.title}]] — ${link.reason}` : `- [[${link.title}]]`))
    .join("\n");

  const lines = content.split("\n");
  const headIdx = lines.findIndex((line) => line.trim() === RELATED_HEADING);
  if (headIdx === -1) {
    return appendSection(content, `${RELATED_HEADING}\n\n${bullets}`);
  }
  // 段落末尾 = 下一个标题行之前（去掉尾部空行，插完补回一个空行）。
  let end = lines.length;
  for (let i = headIdx + 1; i < lines.length; i += 1) {
    if (/^#{1,6}\s/.test(lines[i].trim())) {
      end = i;
      break;
    }
  }
  let insertAt = end;
  while (insertAt > headIdx + 1 && lines[insertAt - 1].trim() === "") insertAt -= 1;
  const tail = end < lines.length ? ["", ...lines.slice(end)] : lines.slice(end);
  return [...lines.slice(0, insertAt), bullets, ...tail].join("\n");
}

/**
 * propose_links 的候选筛选（纯逻辑，verify 直测）：去重 / 去自身 / 去正文已链，
 * 并校验目标标题必须命中当前用户可见文档标题——没命中的丢弃并记入 missing
 * （不进 payload，避免批量/快签时造出幽灵双链）。
 */
export function filterLinkSuggestions(
  doc: { title: string; content: string },
  links: readonly { targetTitle: string; reason: string }[],
  visibleTitles: ReadonlySet<string>,
): { fresh: Array<{ targetTitle: string; reason: string }>; missing: string[] } {
  const seen = new Set<string>();
  const fresh: Array<{ targetTitle: string; reason: string }> = [];
  const missing: string[] = [];
  for (const link of links) {
    const title = link.targetTitle.replace(/\s+/g, " ").trim();
    if (!title || seen.has(title) || title === doc.title) continue;
    seen.add(title);
    if (doc.content.includes(`[[${title}]]`)) continue;
    if (!visibleTitles.has(title)) {
      missing.push(title);
      continue;
    }
    fresh.push({ targetTitle: title, reason: link.reason.trim() });
  }
  return { fresh, missing };
}

export interface CreateProposalInput {
  taskId: string;
  ownerId: string;
  kind: ProposalKind;
  /** new_doc / merge / wiki_structure 没有目标文档；其余 kind 必填（查 PROPOSAL_DEFS）。 */
  targetDocId?: string | null;
  /**
   * edit_doc 的并发依据：建提案那一刻目标文档的 updatedAt 毫秒数。
   * **由服务端从当前行读取**，模型不需要也不应该抄一串毫秒数——
   * 并发语义不变（接受时比对），少一个"模型抄错时间戳"的失败模式。
   */
  baseUpdatedAt?: number | null;
  payload: ProposalPayload;
  rationale: string;
}

/**
 * 落一条 pending 提案。
 *
 * 同一文档同一 kind 的旧 pending 提案先标 superseded（方案 §九-5：
 * "同一文档的 pending edit 提案只留最新"）——新提案基于更新的上下文，
 * 旧提案再签收大概率是错的，留着只会让人签两遍。
 *
 * 目标是**别人共享给我的文档**时，顺带写一条 type=agent 的活动流告知
 * 文档所有者（方案 §11 活动流合流："看到的是他的 Agent 在替我干活"）。
 */
export async function createAgentProposal(
  input: CreateProposalInput,
): Promise<{ id: string }> {
  // 目标文档要求由 PROPOSAL_DEFS.requiresTargetDoc 唯一决定。
  if (PROPOSAL_DEFS[input.kind].requiresTargetDoc && !input.targetDocId) {
    throw new Error(`${input.kind} 提案必须带 targetDocId`);
  }

  // 目标文档所有者：与下面的 supersede 合并成两次查询必须分开（updateMany 拿不到 ownerId）。
  const targetDoc = input.targetDocId
    ? await prisma.document.findUnique({
        where: { id: input.targetDocId },
        select: { ownerId: true },
      })
    : null;

  /**
   * supersede + create 放在同一事务里（批 3）：否则并发签收/重跑时会出现
   * 「旧提案刚被取代、新提案还没写入」的空窗，或两条 pending 短暂并存。
   * 数据库另有部分唯一索引（ownerId, targetDocId, kind WHERE pending）兜底；
   * 命中唯一冲突（并发插入）时整段重跑一次——这次 supersede 能清掉对方那条。
   */
  const createInTx = () =>
    prisma.$transaction(async (tx) => {
      if (input.targetDocId) {
        await tx.agentProposal.updateMany({
          where: {
            ownerId: input.ownerId,
            targetDocId: input.targetDocId,
            kind: input.kind,
            status: "pending",
          },
          data: { status: "superseded", reviewedAt: new Date() },
        });
      }
      return tx.agentProposal.create({
        data: {
          taskId: input.taskId,
          ownerId: input.ownerId,
          kind: input.kind,
          targetDocId: input.targetDocId ?? null,
          baseUpdatedAt:
            typeof input.baseUpdatedAt === "number" ? BigInt(input.baseUpdatedAt) : null,
          payload: JSON.stringify(input.payload),
          rationale: input.rationale.trim().slice(0, 300),
        },
        select: { id: true },
      });
    });

  let row: { id: string };
  try {
    row = await createInTx();
  } catch (e) {
    if (!isPendingUniqueViolation(e)) throw e;
    row = await createInTx();
  }

  // 活动流合流：只对"别人的文档"通知所有者；自己的文档不吵自己。
  if (input.targetDocId && targetDoc && targetDoc.ownerId !== input.ownerId) {
    await notifyActivity({
      type: "agent",
      documentId: input.targetDocId,
      actorId: input.ownerId,
      targetId: targetDoc.ownerId,
      payload: { kind: input.kind },
    });
  }

  logEvent("agent.proposal.created", {
    kind: input.kind,
    targetKind: input.targetDocId ? "doc" : "none",
  });
  return row;
}

/**
 * 提案 pending 唯一索引冲突（并发插入同 owner + target + kind 的 pending）。
 * 只认 P2002；其它错误照常抛出（不掩盖真实故障）。
 */
function isPendingUniqueViolation(e: unknown): boolean {
  return typeof e === "object" && e !== null && (e as { code?: string }).code === "P2002";
}

/**
 * 收敛某任务留下的全部 pending 提案（主流程审查 M9）：重跑任务前调用。
 *
 * `createAgentProposal` 的 supersede 只覆盖「同 targetDocId + 同 kind」，
 * `new_doc` / `merge` 没有目标文档——重跑后旧提案仍是 pending，用户会在
 * 任务台签两遍。状态沿用 `proposal-status.ts` 的唯一来源 `superseded`
 * （「已被取代」，不计入失效率分子）。返回被取代的条数。
 */
export async function supersedePendingOfTask(taskId: string): Promise<number> {
  const done = await prisma.agentProposal.updateMany({
    where: { taskId, status: "pending" },
    data: { status: "superseded", reviewedAt: new Date() },
  });
  return done.count;
}
