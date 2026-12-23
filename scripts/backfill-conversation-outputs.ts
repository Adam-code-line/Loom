/**
 * 一次性回填：给存量「任务产出文档」补上 `sourceConversationId`（对话产出归属）。
 *
 * 背景：对话产出右栏联动方案（docs/05-对话与Agent/对话产出右栏联动方案.md）上线后，
 * 任务自动入库的报告（体检 / 简报）与提案签收新建的文档会写入发起任务的会话，
 * 右栏「产出」Tab 才能看到它们。此前落库的文档没有这个字段，右栏列表查不到；
 * 本脚本按 `AgentTask(conversationId)` 找到对应交付文档并补齐。
 *
 * 约束：
 *   1. **默认 dry-run**：只打印差异，`--apply` 才写库；
 *   2. **幂等**：只补 `sourceConversationId IS NULL` 的文档，已有值不覆盖；
 *   3. **不动 `updatedAt`**：走原生 UPDATE——回填不是用户编辑，不该改"最近更新"排序；
 *   4. **只处理归属明确的任务**：task.conversationId 为空的一律跳过，不猜历史归属。
 *
 * 用法：
 *   npx tsx scripts/backfill-conversation-outputs.ts           # 先看差异
 *   npx tsx scripts/backfill-conversation-outputs.ts --apply   # 确认后写入
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();
const APPLY = process.argv.includes("--apply");
const PAGE = 200;
/** dry-run 只列前 N 条差异，避免整库刷屏。 */
const SAMPLE_LIMIT = 20;

function deliverableFromOutput(output: string | null): string | null {
  if (!output) return null;
  try {
    const parsed = JSON.parse(output) as { deliverableDocId?: unknown };
    return typeof parsed.deliverableDocId === "string" && parsed.deliverableDocId
      ? parsed.deliverableDocId
      : null;
  } catch {
    return null;
  }
}

interface Target {
  docId: string;
  ownerId: string;
  conversationId: string;
  reason: "task_deliverable" | "proposal_applied";
}

async function main() {
  const targets = new Map<string, Target>();

  // 1) 任务交付文档：AgentTask.output.deliverableDocId（体检报告 / 今日简报等自动入库）
  let taskCursor: string | undefined;
  for (;;) {
    const tasks = await prisma.agentTask.findMany({
      where: { conversationId: { not: null } },
      select: { id: true, ownerId: true, conversationId: true, output: true },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(taskCursor ? { cursor: { id: taskCursor }, skip: 1 } : {}),
    });
    if (tasks.length === 0) break;
    taskCursor = tasks[tasks.length - 1].id;

    for (const task of tasks) {
      const docId = deliverableFromOutput(task.output);
      const conversationId = task.conversationId;
      if (!docId || !conversationId) continue;
      targets.set(docId, {
        docId,
        ownerId: task.ownerId,
        conversationId,
        reason: "task_deliverable",
      });
    }
  }

  // 2) 已签收的 new_doc / merge 提案产物：AgentProposal.appliedDocId
  let proposalCursor: string | undefined;
  for (;;) {
    const proposals = await prisma.agentProposal.findMany({
      where: {
        kind: { in: ["new_doc", "merge"] },
        appliedDocId: { not: null },
      },
      select: { id: true, ownerId: true, taskId: true, appliedDocId: true },
      orderBy: { id: "asc" },
      take: PAGE,
      ...(proposalCursor ? { cursor: { id: proposalCursor }, skip: 1 } : {}),
    });
    if (proposals.length === 0) break;
    proposalCursor = proposals[proposals.length - 1].id;

    const taskIds = [...new Set(proposals.map((item) => item.taskId))];
    const tasks = await prisma.agentTask.findMany({
      where: { id: { in: taskIds }, conversationId: { not: null } },
      select: { id: true, conversationId: true },
    });
    const convByTask = new Map(tasks.map((task) => [task.id, task.conversationId]));
    for (const proposal of proposals) {
      const conversationId = convByTask.get(proposal.taskId);
      const docId = proposal.appliedDocId;
      if (!conversationId || !docId || targets.has(docId)) continue;
      targets.set(docId, {
        docId,
        ownerId: proposal.ownerId,
        conversationId,
        reason: "proposal_applied",
      });
    }
  }

  const docIds = [...targets.keys()];
  const docs = docIds.length
    ? await prisma.document.findMany({
        where: { id: { in: docIds } },
        select: { id: true, ownerId: true, title: true, sourceConversationId: true },
      })
    : [];
  const docById = new Map(docs.map((doc) => [doc.id, doc]));

  let scanned = 0;
  let candidates = 0;
  let updated = 0;
  const samples: string[] = [];

  for (const target of targets.values()) {
    scanned += 1;
    const doc = docById.get(target.docId);
    if (!doc || doc.ownerId !== target.ownerId) continue;
    if (doc.sourceConversationId) continue;
    candidates += 1;
    if (samples.length < SAMPLE_LIMIT) {
      samples.push(
        `  ${doc.title}（${doc.id}）→ 会话 ${target.conversationId} [${target.reason}]`,
      );
    }
    if (!APPLY) continue;
    const affected = await prisma.$executeRaw`
      UPDATE "Document"
      SET "sourceConversationId" = ${target.conversationId}
      WHERE id = ${doc.id}
        AND "ownerId" = ${target.ownerId}
        AND "sourceConversationId" IS NULL
    `;
    updated += affected;
  }

  console.log(
    JSON.stringify(
      {
        mode: APPLY ? "apply" : "dry-run",
        scanned,
        candidates,
        updated,
        samples,
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
