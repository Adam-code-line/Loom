/**
 * 本地验收夹具：「产出 → 本次改动」与「待签收默认 diff」（对话产出右栏联动方案 §十）。
 *
 * 为什么用脚本造数据：真实链路要跑一次 LLM 任务才能产出提案，验收成本太高。
 * 这里直接落一份与真实签收后完全同构的数据（提案 + `appliedDiff` 快照）
 * 挂在独立测试用户下，登录后在右栏肉眼验收，验收完 `clean` 清掉。
 *
 * 覆盖的三种条目：
 *   1. 已签收整篇改写（有 diff 快照）——「本次改动」行显示 +6 / −2，点开是 diff；
 *   2. 已签收标签建议（元数据改动）——同一分组显示摘要、无 diff 行；
 *   3. 待签收整篇改写——「待签收提案」默认打开 diff 视图，可切全文。
 * 三篇文档都**不**写 `sourceConversationId`，所以不会被当成"新建产出"，验收目标明确。
 *
 * 用法：
 *   npx tsx scripts/accept-changes-fixture.ts seed      # 造数据，打印会话 URL
 *   npx tsx scripts/accept-changes-fixture.ts clean     # 清掉测试用户及其全部数据
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

const EMAIL = "accept-changes@loom.local";
const TITLE_PREFIX = "验收·";

const BASE_CONTENT = `# 验收主题页

这是验收用的主题页正文。

## 定义
知识库用来沉淀个人知识。

## 边界
只收录与知识管理相关的内容。`;

const CHANGED_CONTENT = `# 验收主题页

这是验收用的主题页正文（已由 AI 改写）。

## 定义
知识库用来沉淀个人知识，并通过对话持续整理。

## 边界
只收录与知识管理相关的内容。

## 延伸
- 索引即分区的知识组织方式`;

/** 与 buildAppliedDiff 同构的行级快照（脚本不引业务模块，避免 alias / 依赖半径）。 */
const APPLIED_DIFF = JSON.stringify({
  titleFrom: "验收·被改动的主题页",
  titleTo: "验收·被改动的主题页",
  added: 6,
  removed: 2,
  truncated: false,
  lines: [
    { kind: "same", text: "# 验收主题页" },
    { kind: "same", text: "" },
    { kind: "del", text: "这是验收用的主题页正文。" },
    { kind: "add", text: "这是验收用的主题页正文（已由 AI 改写）。" },
    { kind: "same", text: "" },
    { kind: "same", text: "## 定义" },
    { kind: "del", text: "知识库用来沉淀个人知识。" },
    { kind: "add", text: "知识库用来沉淀个人知识，并通过对话持续整理。" },
    { kind: "same", text: "" },
    { kind: "same", text: "## 边界" },
    { kind: "same", text: "只收录与知识管理相关的内容。" },
    { kind: "add", text: "" },
    { kind: "add", text: "## 延伸" },
    { kind: "add", text: "- 索引即分区的知识组织方式" },
  ],
});

async function seed(): Promise<void> {
  const user = await prisma.user.upsert({
    where: { email: EMAIL },
    update: {},
    create: { id: `acc-${Date.now()}`, email: EMAIL, name: "验收机器人", emailVerified: true },
  });

  const conversation = await prisma.conversation.create({
    data: {
      title: `${TITLE_PREFIX}改动记录`,
      providerId: "openai",
      modelId: "gpt-4.1-mini",
      ownerId: user.id,
    },
  });

  const docChanged = await prisma.document.create({
    data: {
      title: "验收·被改动的主题页",
      content: CHANGED_CONTENT,
      docKind: "note",
      ownerId: user.id,
    },
  });
  const docPending = await prisma.document.create({
    data: {
      title: "验收·等待签收的主题页",
      content: BASE_CONTENT,
      docKind: "note",
      ownerId: user.id,
    },
  });
  const docTagged = await prisma.document.create({
    data: {
      title: "验收·标签改动",
      content: "# 标签验收\n\n这篇只验证元数据改动的摘要展示。",
      docKind: "note",
      ownerId: user.id,
    },
  });

  const taskBase = {
    ownerId: user.id,
    providerId: "openai",
    modelId: "gpt-4.1-mini",
    conversationId: conversation.id,
    trigger: "manual",
    source: "chat",
  };

  const taskEdit = await prisma.agentTask.create({
    data: { ...taskBase, kind: "wiki_compile", goal: "验收：整篇改写主题页", status: "done", finishedAt: new Date() },
  });
  const taskTag = await prisma.agentTask.create({
    data: { ...taskBase, kind: "lint_audit", goal: "验收：标签建议", status: "done", finishedAt: new Date() },
  });
  const taskPending = await prisma.agentTask.create({
    data: { ...taskBase, kind: "wiki_compile", goal: "验收：待签收整篇改写", status: "awaiting_review" },
  });

  await prisma.agentProposal.create({
    data: {
      taskId: taskEdit.id,
      ownerId: user.id,
      kind: "edit_doc",
      targetDocId: docChanged.id,
      appliedDocId: docChanged.id,
      payload: JSON.stringify({ newContent: CHANGED_CONTENT }),
      rationale: "补齐主题页的延伸段落，串联索引即分区的组织方式",
      status: "accepted",
      appliedDiff: APPLIED_DIFF,
      reviewedAt: new Date(Date.now() - 5 * 60_000),
    },
  });

  await prisma.agentProposal.create({
    data: {
      taskId: taskTag.id,
      ownerId: user.id,
      kind: "tag_suggestions",
      targetDocId: docTagged.id,
      appliedDocId: docTagged.id,
      payload: JSON.stringify({ add: ["知识管理", "主题页"], remove: [] }),
      rationale: "正文讨论知识组织方式，建议补两个上游标签",
      status: "accepted",
      reviewedAt: new Date(Date.now() - 60 * 60_000),
    },
  });

  await prisma.agentProposal.create({
    data: {
      taskId: taskPending.id,
      ownerId: user.id,
      kind: "edit_doc",
      targetDocId: docPending.id,
      baseUpdatedAt: BigInt(docPending.updatedAt.getTime()),
      payload: JSON.stringify({
        title: "验收·等待签收的主题页（改版）",
        newContent: `${BASE_CONTENT}\n\n## 新增一段\n这段是待签收提案里的新内容。`,
      }),
      rationale: "补一段与验收相关的说明",
      status: "pending",
    },
  });

  console.log(
    JSON.stringify(
      {
        email: EMAIL,
        conversationId: conversation.id,
        conversationUrl: `/c/${conversation.id}`,
        docs: { changed: docChanged.id, pending: docPending.id, tagged: docTagged.id },
      },
      null,
      2,
    ),
  );
}

async function clean(): Promise<void> {
  const user = await prisma.user.findUnique({ where: { email: EMAIL }, select: { id: true } });
  if (!user) {
    console.log("没有验收用户，无需清理");
    return;
  }
  // 用户删掉即级联删会话 / 任务 / 提案 / 文档（schema onDelete: Cascade）。
  await prisma.user.delete({ where: { id: user.id } });
  // 魔法链接的 Verification 行不挂外键，按 identifier 单独清。
  await prisma.verification.deleteMany({ where: { identifier: EMAIL } });
  console.log(`已清理验收用户 ${EMAIL}`);
}

const mode = process.argv[2];

async function main(): Promise<void> {
  if (mode === "seed") await seed();
  else if (mode === "clean") await clean();
  else {
    console.error("用法：npx tsx scripts/accept-changes-fixture.ts seed|clean");
    process.exitCode = 1;
  }
  await prisma.$disconnect();
}

void main().catch(async (error) => {
  console.error(error);
  await prisma.$disconnect();
  process.exitCode = 1;
});
