import { readFileSync } from "node:fs";

import { parseBlocks } from "@/lib/chat/blocks-parser";
import {
  anchorFieldsForSelection,
  excerptForAnchor,
  locateQuoteRange,
  normalizedOffsets,
  resolveAnchor,
} from "@/lib/documents/comment-anchor";
import {
  joinPresence,
  leavePresence,
  presenceSnapshot,
  setPresenceEditing,
} from "@/lib/documents/presence";
import { mergeConflictBlocks, summarizeConflict } from "@/lib/documents/conflict-merge";

import { check } from "./_harness";

/**
 * 块级评论（团队协作方案 §5.1，P1 批次①）。
 *
 * 核心是 §十一-1 的定案：文档块 id 是**字符偏移的位置型 id**（blk_md_<at>），
 * 前置编辑必漂移——所以评论挂 (seq, kind, textHash) 锚点三元组 + 失配降级，
 * 而不是直接挂 blockId。这里先用解析器把"会漂移"这个事实锁进回归
 * （将来谁改了 id 方案，这条断言会提醒他重新评估评论锚点设计）。
 */

/* ── 1. §十一-1 定案的依据：块 id 随前置编辑漂移 ─────────────── */
const CHART_FENCE =
  '```chart\n{ "chartType": "bar", "data": [{"name": "A", "value": 1}] }\n```\n\n';
const before = `开头一段。\n\n${CHART_FENCE}结尾一段。`;
const beforeBlocks = parseBlocks(before, { messageId: "probe" });
const fenceBefore = beforeBlocks.find((b) => b.kind === "chart")!;
// 围栏块不带原文（parsed Block 是内容层），原文锚点在批次②走 scanBlockSpans；
// 这里用 markdown 块的 source 验证"原文不变 → hash 可作锚点"。
// markdown 块在 parser 产物上带 source（schema 内容层没有该字段），安全读取。
// 注意 markdown 块以围栏为界（空行不切分）：前置要插围栏而不是纯文本，
// 否则会并进第一个 markdown span，起不到"位移"作用。
const blockSource = (b: unknown) => {
  const s = (b as { source?: unknown }).source;
  return typeof s === "string" ? s : "";
};
const mdBefore = beforeBlocks.find((b) => b.kind === "markdown" && blockSource(b).includes("开头"))!;

const after = `${CHART_FENCE}${before}`;
const afterBlocks = parseBlocks(after, { messageId: "probe" });
const mdAfter = afterBlocks.find((b) => b.kind === "markdown" && blockSource(b).includes("开头"))!;
const fenceAfter = afterBlocks.find((b) => b.kind === "chart" && b.id !== fenceBefore.id)!;

check("同一围栏在前置编辑后 id 漂移（锚点设计的依据，§十一-1）", fenceBefore.id !== fenceAfter.id);
check("markdown 块 id 同样漂移（位置型 id 的通病）", mdBefore.id !== mdAfter.id);
check("原文本身不变（hash 锚点能对上）", blockSource(mdBefore) === blockSource(mdAfter));

/* ── 2. 评论 API 的权限口径 ──────────────────────────────────── */
const commentsSrc = readFileSync("src/app/api/documents/[id]/comments/route.ts", "utf8");
check("GET 评论流 view 档过闸（撤共享后评论随之不可见）", commentsSrc.includes("docVisibleWhere(vis)"));
check("POST 发评论 comment 档过闸", commentsSrc.includes('docVisibleWhere(vis, "comment")'));
check(
  "锚点三元组齐了才存（半截锚点等于没有）",
  commentsSrc.includes("anchor?.seq ?? null") && commentsSrc.includes("anchor?.hash ?? null"),
);
check("评论内容有长度上限", commentsSrc.includes("BODY_MAX"));

const resolveSrc = readFileSync(
  "src/app/api/documents/[id]/comments/[commentId]/route.ts",
  "utf8",
);
check("resolved 标记 edit 档过闸（owner/edit 权力，§5.1）", resolveSrc.includes('docVisibleWhere(vis, "edit")'));

/* ── 3. 活动流写入收敛 ───────────────────────────────────────── */
const activitySrc = readFileSync("src/lib/documents/activity.ts", "utf8");
check("actor 自己不发通知（target === actor 跳过）", activitySrc.includes("targetId === input.actorId"));
check("活动写失败留痕不阻塞主写入点", activitySrc.includes("collab.activity_write_failed"));
check("评论写入点发活动", commentsSrc.includes("notifyActivities"));

/* ── 3.5 锚点工具（批次②） ───────────────────────────────────── */
const anchorSrc = readFileSync("src/lib/documents/comment-anchor.ts", "utf8");
check("blockHash 确定性指纹（FNV-1a，非安全用途要注明）", anchorSrc.includes("FNV-1a") && anchorSrc.includes("export function blockHash"));
check("resolveAnchor 三态：located / moved / lost", anchorSrc.includes('"located"') && anchorSrc.includes('"moved"') && anchorSrc.includes('"lost"'));

const panelSrc = readFileSync("src/components/docs/DocComments.tsx", "utf8");
check(
  "评论面板用 resolveAnchor 判位 + lost 降级展示（不猜位置）",
  panelSrc.includes("resolveAnchor") && panelSrc.includes("原文已改"),
);
check(
  "面板提及候选来自服务端 mentionOptions（表单选人，不解析正文，§十一-3）",
  panelSrc.includes("mentionOptions") && panelSrc.includes("mentions: [...mentions]"),
);
check("resolved 更新后统一 reload 回 truth（共享数据源一起刷）", panelSrc.includes("await reload()") && panelSrc.includes("setError(\"状态更新失败\")"));

const editorSrc2 = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
check(
  "编辑器用 scanBlockSpans + blockHash 算当前锚点序列（与创建同源）",
  editorSrc2.includes("scanBlockSpans") && editorSrc2.includes("blockHash("),
);
check(
  "canViewComments 与 canComment 分离（view 可读评论流，§5.1）",
  editorSrc2.includes("canViewComments") && editorSrc2.includes("commentsOpen && canViewComments"),
);
check(
  "只读接收者的块评论泡不受 readOnly 连坐（评论是旁注不是写动作）",
  readFileSync("src/components/docs/DocBlock.tsx", "utf8").includes(
    "readOnly && canComment && (onComment || quickComment)",
  ),
);
const commentsRouteSrc = readFileSync("src/app/api/documents/[id]/comments/route.ts", "utf8");
check(
  "GET 下发提及候选（owner + user 授权对象；接收者不能调 owner/edit 闸的 /shares）",
  commentsRouteSrc.includes("mentionOptions") && commentsRouteSrc.includes("subjectType: \"user\""),
);

/* ── 3.7 块旁淡显评论（批次②打磨） ────────────────────────────── */
// B1 解耦后评论副作用收进 useDocCommentsController（DocEditor 只消费），
// 契约断言改读新文件——规则本身不变。
const controllerSrc = readFileSync(
  "src/components/docs/useDocCommentsController.ts",
  "utf8",
);
check(
  "评论取数是共享 hook（面板与块旁淡显行一次 GET 两个消费面）",
  panelSrc.includes("export function useDocComments") &&
    controllerSrc.includes("useDocComments(docId, canViewComments)"),
);
check(
  "块旁只挂未解决且对位成功的评论（resolved/整篇/lost 不上块旁）",
  controllerSrc.includes("item.resolved || !item.anchor") &&
    controllerSrc.includes("ra.status === \"lost\"") &&
    controllerSrc.includes("continue"),
);
const blockSrc2 = readFileSync("src/components/docs/DocBlock.tsx", "utf8");
check(
  "淡显旁注在块右侧（left-full 绝对定位，xl 屏显示）+ 小字弱化 + 前 2 条 + 折叠计数",
  blockSrc2.includes("left-full") &&
    blockSrc2.includes("hidden w-60 xl:block") &&
    blockSrc2.includes("text-muted-foreground/80") &&
    blockSrc2.includes("slice(0, 2)") &&
    blockSrc2.includes("还有") &&
    blockSrc2.includes("print:hidden"),
);
check("评论按钮带未解决徽标", editorSrc2.includes("unresolvedCount"));

/* ── 3.8 活动流 + 铃铛（批次③） ──────────────────────────────── */
const actSrc = readFileSync("src/lib/documents/activity.ts", "utf8");
check(
  "notifyActivity 自跳过 + 旁路失败 logEvent 留痕（可观测性规矩）",
  actSrc.includes("input.targetId === input.actorId") && actSrc.includes("collab.activity_write_failed"),
);
check("ActivityType 含 revoke（撤共享也是事件）", actSrc.includes('"shared" | "revoke"'));

const sharesSrc = readFileSync("src/app/api/documents/[id]/shares/route.ts", "utf8");
check(
  "授共享写入点：只发新授（改档不重复吵），team 对象通知全体在队成员",
  sharesSrc.includes("if (!existed)") && sharesSrc.includes("member.findMany") && sharesSrc.includes('type: "shared"'),
);
const shareDelSrc = readFileSync("src/app/api/documents/[id]/shares/[shareId]/route.ts", "utf8");
check(
  "撤共享写入点：revoke 只发 user 对象（团队授权不点名个人）",
  shareDelSrc.includes('type: "revoke"') && shareDelSrc.includes("subjectType === \"user\""),
);
const docPatchSrc = readFileSync("src/app/api/documents/[id]/route.ts", "utf8");
check(
  "接收者编辑写入点：正文真变化才发 edit 给 owner",
  docPatchSrc.includes('type: "edit"') && docPatchSrc.includes("body.content !== current.content"),
);

const actsApiSrc = readFileSync("src/app/api/activities/route.ts", "utf8");
check(
  "活动 GET：target=我 + 未读封顶 99 + actor/标题服务端解析（前端不做 id 猜谜）",
  actsApiSrc.includes("targetId: user.id") && actsApiSrc.includes("Math.min(unreadCount, 99)") && actsApiSrc.includes("nameById") && actsApiSrc.includes("titleById"),
);
check("POST markAllRead 全量标已读（updateMany）", actsApiSrc.includes("markAllRead") && actsApiSrc.includes("updateMany"));

const bellSrc = readFileSync("src/components/notifications/NotificationBell.tsx", "utf8");
check(
  "统一通知中心：空闲 60s / 在途 15s 轮询 + 后台标签页暂停 + 关闭面板才标已见（wasOpen）",
  bellSrc.includes("POLL_IDLE_MS = 60_000") &&
    bellSrc.includes("POLL_ACTIVE_MS = 15_000") &&
    bellSrc.includes("refetchIntervalInBackground: false") &&
    bellSrc.includes("wasOpen") &&
    bellSrc.includes('body: JSON.stringify({ markSeen: true })'),
);
check(
  "铃铛面板项可跳任务详情 / 文档页 / 知识库摘要带",
  bellSrc.includes("onNavigate(`/tasks/${item.taskId}`)") &&
    bellSrc.includes("onNavigate(`/docs/${item.documentId}`)") &&
    bellSrc.includes('case "knowledge":') &&
    bellSrc.includes("onNavigate(item.href)"),
);
check(
  "铃铛全局挂在 AppShell（不再分散挂各文档页头）",
  readFileSync("src/components/layout/AppShell.tsx", "utf8").includes("<NotificationBell />") &&
    !readFileSync("src/app/docs/all/page.tsx", "utf8").includes("ActivityBell") &&
    !readFileSync("src/app/docs/[id]/page.tsx", "utf8").includes("ActivityBell"),
);
check(
  "铃铛只对低风险给批量 / 一键，内容类只留详情入口（提案简化方案 §4.2）",
  bellSrc.includes("/api/agent/proposals/batch-accept") &&
    bellSrc.includes("lowRiskProposals") &&
    bellSrc.includes("LOW_RISK_BATCH_LIMIT") &&
    (() => {
      const cardSrc = readFileSync(
        "src/components/notifications/NotificationProposalCard.tsx",
        "utf8",
      );
      return (
        cardSrc.includes("const canQuickAct = proposal.lowRisk || isStructure") &&
        cardSrc.includes('proposal.kind === "wiki_structure"') &&
        cardSrc.includes("proposal.details") &&
        cardSrc.includes("/today?view=all#review")
      );
    })(),
);
const notifApiSrc = readFileSync("src/app/api/notifications/route.ts", "utf8");
check(
  "/api/notifications：GET 合并 feed（loadNotificationFeed）+ POST 接受 markSeen 标已见",
  notifApiSrc.includes("loadNotificationFeed") &&
    notifApiSrc.includes("markNotificationsSeen") &&
    notifApiSrc.includes("markSeen"),
);

/* ── 3.9 修订署名 + 防抖邮件（批次④） ────────────────────────── */
const revSrc = readFileSync("src/lib/documents/revisions.ts", "utf8");
check("snapshotDocument 带 authorId（owner 存版也记名）", revSrc.includes("authorId: authorId ?? null"));
const revRouteSrc = readFileSync("src/app/api/documents/[id]/revisions/route.ts", "utf8");
check(
  "手动版本署名（可能是 edit 档接收者）+ GET 批量解析作者",
  revRouteSrc.includes("snapshotDocument(id, note, user.id)") && revRouteSrc.includes("nameById"),
);
check(
  "五处快照调用点全传操作者（定稿×2 / 回滚 / 发布 / 手动）",
  (readFileSync("src/app/api/documents/route.ts", "utf8").match(/snapshotDocument\([^)]*, user\.id\)/g) ?? []).length >= 2 &&
    readFileSync("src/app/api/documents/[id]/revisions/[revId]/restore/route.ts", "utf8").includes('"回滚前", user.id') &&
    readFileSync("src/app/api/documents/[id]/publish/route.ts", "utf8").includes('"发布", user.id'),
);
check(
  "版本抽屉显示署名（无署名的旧行降级不显示）",
  readFileSync("src/components/docs/DocHistory.tsx", "utf8").includes("item.author ?"),
);

const digestSrc = readFileSync("src/lib/documents/email-digest.ts", "utf8");
check(
  "邮件摘要只对 mention/comment + 一小时防抖窗口 + 未配 Key 静默跳过",
  digestSrc.includes('in: ["comment", "mention"]') && digestSrc.includes("DIGEST_WINDOW_MS") && digestSrc.includes("collab.email_digest_skipped"),
);
check("邮件发送成功/失败 logEvent 留痕", digestSrc.includes("collab.email_digest_sent") && digestSrc.includes("collab.email_digest_failed"));
check(
  "触发挂在 notifyActivity 且 fire-and-forget（主链路零感知）",
  actSrc.includes("void maybeSendDigestEmail(input.targetId)") && actSrc.includes('"mention" || input.type === "comment"'),
);

/* ── 3.8 移动端抽屉细节（§13.4） ─────────────────────────────── */
const commentsUiSrc = readFileSync("src/components/docs/DocComments.tsx", "utf8");
check(
  "抽屉列表独立滚动、发表区吸底（列表滚、输入框不动）",
  commentsUiSrc.includes('variant === "drawer"') &&
    commentsUiSrc.includes("flex-1 min-h-0 overflow-y-auto") &&
    commentsUiSrc.indexOf("const composer") < commentsUiSrc.indexOf('variant === "drawer"'),
);
check(
  "关闭抽屉后焦点回到右缘拉手",
  editorSrc2.includes("commentTabRef") &&
    editorSrc2.includes("closeCommentDrawer") &&
    editorSrc2.includes("commentTabRef.current?.focus()"),
);

/* ── 4. 表与迁移 ─────────────────────────────────────────────── */
check("schema 有 DocumentComment / DocumentActivity / Revision.authorId", (() => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  return (
    schema.includes("model DocumentComment") &&
    schema.includes("model DocumentActivity") &&
    /model DocumentRevision[\s\S]*?authorId/.test(schema)
  );
})());
check("迁移登记：评论/活动两表在基线迁移里（迁移链已压扁为 0_init）", (() => {
  const migration = readFileSync("prisma/migrations/0_init/migration.sql", "utf8");
  return (
    migration.includes('CREATE TABLE "DocumentComment"') &&
    migration.includes('CREATE TABLE "DocumentActivity"') &&
    migration.includes('"authorId"')
  );
})());

/* ── 5. 引文锚点 v2 + 回复线程（文档编辑器优化 §5.4 / §5.3） ─────── */

check("schema 有引文锚点 / 回复自关联 / 版本 chars 列", (() => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  return (
    schema.includes("anchorQuote") &&
    schema.includes("anchorPrefix") &&
    schema.includes("anchorSuffix") &&
    schema.includes("parentId") &&
    /model DocumentRevision[\s\S]*?chars\s+Int/.test(schema)
  );
})());

check("resolveAnchor 引文优先：整块 hash 变了但引文还在 → 对位到新块", (() => {
  const ra = resolveAnchor(
    { seq: 0, kind: "markdown", hash: "deadbeef", quote: "被评论的那句话" },
    ["11111111", "22222222"],
    ["开头改写过的段落", "这里还留着被评论的那句话。"],
  );
  return ra.status === "moved" && ra.seq === 1;
})());

check("resolveAnchor 保留旧数据路径：无引文时仍按 hash 对位", (() => {
  const ra = resolveAnchor({ seq: 0, kind: "markdown", hash: "22222222" }, ["11111111", "22222222"]);
  return ra.status === "moved" && ra.seq === 1;
})());

check("resolveAnchor 引文也对不上 → 失配降级（不硬猜）", (() => {
  const ra = resolveAnchor(
    { seq: 0, kind: "markdown", hash: "deadbeef", quote: "已经删掉的话" },
    ["11111111"],
    ["完全不同的内容"],
  );
  return ra.status === "lost";
})());

check("excerptForAnchor 去掉围栏/标题符号，给出可读引文", (() => {
  const quote = excerptForAnchor("## 标题\n\n```ts\nconst a = 1;\n```");
  return Boolean(quote) && !quote!.includes("```") && !quote!.includes("##");
})());

const commentPatchSrc = readFileSync(
  "src/app/api/documents/[id]/comments/[commentId]/route.ts",
  "utf8",
);
check(
  "编辑/删除自己的评论：作者校验 + PATCH 正文 + DELETE",
  commentPatchSrc.includes("只能编辑自己的评论") &&
    commentPatchSrc.includes("只能删除自己的评论") &&
    commentPatchSrc.includes("export const DELETE"),
);
check(
  "回复：parentId 必须属于同一篇文档（防跨文档串线程）",
  commentsSrc.includes("parentId") && commentsSrc.includes("父评论不存在"),
);

/* ── 5.1 历史数据（§6.1 / §6.4） ─────────────────────────────── */
const revRouteSrc2 = readFileSync("src/app/api/documents/[id]/revisions/route.ts", "utf8");
check(
  "版本列表不再 select 正文（只读 chars 列）",
  revRouteSrc2.includes("chars: true") && !revRouteSrc2.includes("content: true"),
);
check("快照写入 chars（chars = content.length）", revSrc.includes("chars: doc.content.length"));
check("PATCH 保存成功后按阈值自动快照", docPatchSrc.includes("snapshotIfDue"));

/* ── 6. 选区锚点 v3（C1） ─────────────────────────────────────── */

check("schema 有选区偏移列（可空，旧评论不受影响）", (() => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  return schema.includes("anchorStart Int?") && schema.includes("anchorEnd   Int?");
})());

check("C1 迁移已登记（只加两列，不动旧数据）", (() => {
  const migration = readFileSync(
    "prisma/migrations/20261205180000_doc_comments_range_anchor/migration.sql",
    "utf8",
  );
  return (
    migration.includes('ADD COLUMN "anchorStart" INTEGER') &&
    migration.includes('ADD COLUMN "anchorEnd" INTEGER') &&
    !migration.includes("DROP")
  );
})());

check("选区锚点：引文取选中文本、偏移是块归一化文本下标", (() => {
  const text = "开头一句话。被评论的这句在中间。结尾。";
  const start = text.indexOf("被评论的这句");
  const fields = anchorFieldsForSelection(text, start, start + "被评论的这句".length);
  return Boolean(fields) && fields!.quote === "被评论的这句" && fields!.start === start;
})());

check("选区前后空白的偏移按裁掉空白后的选区计算", (() => {
  const text = "alpha   beta gamma";
  const fields = anchorFieldsForSelection(text, 5, 12);
  // 裁掉前导空白后是 "beta"，在归一化文本（去空白）里从 5 开始。
  return Boolean(fields) && fields!.quote === "beta" && fields!.start === 5 && fields!.end === 9;
})());

check("纯空白选区不生成锚点（不猜位置）", (() => {
  return anchorFieldsForSelection("alpha   beta", 5, 8) === null;
})());

check("normalizedOffsets 把原文区间换算成去空白下标", (() => {
  const offsets = normalizedOffsets("a b\n c", 0, 6);
  return offsets.start === 0 && offsets.end === 3;
})());

check("块内引文定位：同一句话出现两次时用前后文挑对那处", (() => {
  const text = "第一处：要评论的话。中间。第二处：要评论的话。";
  const range = locateQuoteRange(text, {
    quote: "要评论的话",
    prefix: "第二处：",
  });
  return Boolean(range) && text.slice(range!.start, range!.end) === "要评论的话" && range!.start > text.indexOf("中间");
})());

check("块内引文定位：前后文缺失时用创建时偏移挑最近的一处", (() => {
  const text = "重复的话。中间很长的一段。重复的话。";
  const second = text.lastIndexOf("重复的话");
  const range = locateQuoteRange(text, { quote: "重复的话", start: second });
  return Boolean(range) && range!.start === second;
})());

check("块内引文定位：引文已删 → null（降级为块级，不硬猜）", (() => {
  return locateQuoteRange("完全不同的内容", { quote: "已经删掉的话" }) === null;
})());

check(
  "选区锚点 API 双写：POST 收 start/end、GET 原样返回",
  (() => {
    const src = readFileSync("src/app/api/documents/[id]/comments/route.ts", "utf8");
    return (
      src.includes("anchorStart:") &&
      src.includes("anchorEnd:") &&
      src.includes("a.start! >= 0") &&
      src.includes("r.anchorStart !== null")
    );
  })(),
);

check("两套渲染面都接入选区评论（编辑面 + 只读面同一入口）", (() => {
  const editorSrc = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
  const bnSrc = readFileSync("src/components/docs/BlockNoteDocEditor.tsx", "utf8");
  return (
    editorSrc.includes("useDomSelectionComment") &&
    editorSrc.includes("SelectionCommentButton") &&
    bnSrc.includes("onSelectionComment") &&
    bnSrc.includes("SelectionCommentButton")
  );
})());

check("发表时把选区偏移一起写进锚点（buildAnchorPayload 带 start/end）", (() => {
  const src = readFileSync("src/lib/documents/comment-anchor.ts", "utf8");
  return src.includes("CommentAnchorDraft") && src.includes("start !== undefined") && src.includes("end !== undefined");
})());

check("评论引文高亮走 CSS Custom Highlight（不插 DOM，兼容两套渲染面）", (() => {
  const src = readFileSync("src/components/docs/useDocCommentHighlights.ts", "utf8");
  return (
    src.includes("CSS") &&
    src.includes("highlights") &&
    src.includes("new Highlight") &&
    src.includes("locateQuoteRange") &&
    // 样式必须运行时注入：Turbopack 解析 `::highlight()` 会构建失败。
    src.includes("ensureHighlightStyles") &&
    src.includes("::highlight(")
  );
})());

/* ── 7. 评论未读（C2） ───────────────────────────────────────── */

check("未读游标是一人一文档一行，不建评论×用户放大表", (() => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  return (
    schema.includes("model DocumentReadState") &&
    schema.includes("@@unique([documentId, userId])") &&
    schema.includes("lastReadAt DateTime @default(now())")
  );
})());

check("C2 迁移已登记（建表 + 唯一键 + 级联删）", (() => {
  const sql = readFileSync(
    "prisma/migrations/20261205190000_document_read_state/migration.sql",
    "utf8",
  );
  return (
    sql.includes('CREATE TABLE "DocumentReadState"') &&
    sql.includes('UNIQUE INDEX "DocumentReadState_documentId_userId_key"') &&
    sql.includes("ON DELETE CASCADE")
  );
})());

check("未读口径：别人发的、晚于游标；无游标视为全部已读", (() => {
  const src = readFileSync("src/app/api/documents/[id]/comments/route.ts", "utf8");
  return (
    src.includes("documentReadState.findUnique") &&
    src.includes("authorId: { not: user.id }") &&
    src.includes("createdAt: { gt: readState.lastReadAt }") &&
    src.includes(": 0;") &&
    src.includes("unreadCount,")
  );
})());

check("标记已读走独立 POST，权限与读评论一致（view 档）", (() => {
  const src = readFileSync("src/app/api/documents/[id]/comments/read/route.ts", "utf8");
  return (
    src.includes("documentReadState.upsert") &&
    src.includes("docVisibleWhere") &&
    src.includes("lastReadAt: now")
  );
})());

check("前端已读上报节流 + 打开评论栏才推进游标", (() => {
  const hookSrc = readFileSync("src/components/docs/DocComments.tsx", "utf8");
  const controllerSrc = readFileSync("src/components/docs/useDocCommentsController.ts", "utf8");
  return (
    hookSrc.includes("lastMarkedRef") &&
    hookSrc.includes("5_000") &&
    hookSrc.includes("unreadCount") &&
    controllerSrc.includes("commentsData.markRead()") &&
    controllerSrc.includes("if (!commentsOpen || !canViewComments) return;")
  );
})());

check("未读入口：右栏统一分段键与右缘拉手在关闭态优先显示未读数", (() => {
  const tabs = readFileSync("src/components/docs/DocRailTabs.tsx", "utf8");
  const editor = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
  return (
    tabs.includes("unread > 0") &&
    tabs.includes("条未读") &&
    editor.includes("unreadCount > 0") &&
    editor.includes("条未读评论")
  );
})());

/* ── 8. 在线 presence（C3） ─────────────────────────────────── */

check("presence：多标签按 userId 去重、编辑中优先、离开只移除自己那条连接", (() => {
  const doc = "verify-presence-dedupe";
  joinPresence(doc, { connectionId: "c1", userId: "u1", name: "甲" });
  joinPresence(doc, { connectionId: "c2", userId: "u1", name: "甲" });
  joinPresence(doc, { connectionId: "c3", userId: "u2", name: "乙" });
  setPresenceEditing(doc, "u2", true);
  const before = presenceSnapshot(doc);
  const ok =
    before.length === 2 &&
    before[0]!.userId === "u2" &&
    before[0]!.editing &&
    before[1]!.editing === false;
  leavePresence(doc, "c1");
  const after = presenceSnapshot(doc);
  const stillThere = after.length === 2; // 同一用户还有 c2 打开着
  leavePresence(doc, "c2");
  leavePresence(doc, "c3");
  return ok && stillThere && presenceSnapshot(doc).length === 0;
})());

check("presence：撤销编辑后回到在线，不残留编辑标记", (() => {
  const doc = "verify-presence-editing";
  joinPresence(doc, { connectionId: "c1", userId: "u1", name: "甲" });
  setPresenceEditing(doc, "u1", true);
  const editing = presenceSnapshot(doc)[0]?.editing === true;
  setPresenceEditing(doc, "u1", false);
  const idle = presenceSnapshot(doc)[0]?.editing === false;
  leavePresence(doc, "c1");
  return editing && idle;
})());

check("presence：30s 无心跳离线、编辑态 15s 过期", (() => {
  const src = readFileSync("src/lib/documents/presence.ts", "utf8");
  return src.includes("STALE_MS = 30_000") && src.includes("EDITING_TTL_MS = 15_000");
})());

check("SSE 通道：view 档鉴权、10s 心跳、事件流头不缓冲", (() => {
  const src = readFileSync("src/app/api/documents/[id]/presence/route.ts", "utf8");
  return (
    src.includes("docVisibleWhere") &&
    src.includes("text/event-stream") &&
    src.includes("X-Accel-Buffering") &&
    src.includes("10_000") &&
    src.includes("joinPresence") &&
    src.includes("leavePresence") &&
    src.includes('typeof body.editing !== "boolean"')
  );
})());

check("前端在线订阅：断线退避、隐藏暂停、卸载尽力离开", (() => {
  const src = readFileSync("src/components/docs/useDocPresence.ts", "utf8");
  return (
    src.includes("new EventSource") &&
    src.includes("5_000") &&
    src.includes("visibilitychange") &&
    src.includes("sendBeacon") &&
    src.includes("keepalive")
  );
})());

check("在线头像进入工具条，无人时不占位", (() => {
  const editor = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
  const toolbar = readFileSync("src/components/docs/DocToolbar.tsx", "utf8");
  const presence = readFileSync("src/components/docs/DocPresence.tsx", "utf8");
  return (
    editor.includes("useDocPresence") &&
    editor.includes("presenceSlot") &&
    toolbar.includes("presenceSlot") &&
    presence.includes("正在编辑") &&
    presence.includes("members.length === 0")
  );
})());

/* ── 9. 保存冲突降级（C4） ─────────────────────────────────── */

const CONFLICT_LOCAL = "开头相同。\n\n第二段是本地写的。\n\n结尾也相同。";
const CONFLICT_SERVER = "开头相同。\n\n第二段是服务端的。\n\n结尾也相同。";

check("冲突摘要按段落对齐：只标出真正不同的那段", (() => {
  const summary = summarizeConflict(CONFLICT_LOCAL, CONFLICT_SERVER);
  return (
    summary.comparable &&
    summary.localBlocks === 3 &&
    summary.changed.length === 1 &&
    summary.changed[0]!.index === 1 &&
    summary.changed[0]!.local.includes("本地") &&
    summary.changed[0]!.server.includes("服务端")
  );
})());

check("逐块采纳只替换勾选段，其余本地内容与排版保持", (() => {
  const merged = mergeConflictBlocks(CONFLICT_LOCAL, CONFLICT_SERVER, [1]);
  return (
    merged !== null &&
    merged.includes("第二段是服务端的") &&
    !merged.includes("第二段是本地写的") &&
    merged.includes("开头相同。") &&
    merged.includes("结尾也相同。") &&
    merged.split("\n\n").length === 3
  );
})());

check("块数不一致不做块级合并（结构分叉只能整份取舍）", (() => {
  const summary = summarizeConflict("甲段。\n\n乙段。", "只有一个大段，把两段并了。");
  return !summary.comparable && mergeConflictBlocks("甲段。\n\n乙段。", "只有一个大段，把两段并了。", [0]) === null;
})());

check("冲突条展示差异摘要与逐块入口，合并后以服务端版本为 base", (() => {
  const banner = readFileSync("src/components/docs/DocConflictBanner.tsx", "utf8");
  const editorHook = readFileSync("src/components/docs/useDocumentEditor.ts", "utf8");
  const editor = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
  return (
    banner.includes("summarizeConflict") &&
    banner.includes("逐块对比") &&
    banner.includes("采用所选块并保存") &&
    banner.includes("mergeConflictBlocks") &&
    editorHook.includes("mergeFromServer") &&
    editorHook.includes("baseRef.current = doc.updatedAt") &&
    editor.includes("mergeFromServer")
  );
})());
