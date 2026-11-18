import { readFileSync } from "node:fs";

import { parseBlocks } from "@/lib/chat/blocks-parser";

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
  readFileSync("src/components/docs/DocBlock.tsx", "utf8").includes("readOnly && canComment && onComment"),
);
const commentsRouteSrc = readFileSync("src/app/api/documents/[id]/comments/route.ts", "utf8");
check(
  "GET 下发提及候选（owner + user 授权对象；接收者不能调 owner/edit 闸的 /shares）",
  commentsRouteSrc.includes("mentionOptions") && commentsRouteSrc.includes("subjectType: \"user\""),
);

/* ── 3.7 块旁淡显评论（批次②打磨） ────────────────────────────── */
check(
  "评论取数是共享 hook（面板与块旁淡显行一次 GET 两个消费面）",
  panelSrc.includes("export function useDocComments") && editorSrc2.includes("useDocComments(docId, canViewComments)"),
);
check(
  "块旁只挂未解决且对位成功的评论（resolved/整篇/lost 不上块旁）",
  editorSrc2.includes("item.resolved || !item.anchor") && editorSrc2.includes("ra.status === \"lost\"") && editorSrc2.includes("continue"),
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

/* ── 4. 表与迁移 ─────────────────────────────────────────────── */
check("schema 有 DocumentComment / DocumentActivity / Revision.authorId", (() => {
  const schema = readFileSync("prisma/schema.prisma", "utf8");
  return (
    schema.includes("model DocumentComment") &&
    schema.includes("model DocumentActivity") &&
    /model DocumentRevision[\s\S]*?authorId/.test(schema)
  );
})());
check("迁移文件登记（手写纯增量纪律）", (() => {
  const migration = readFileSync(
    "prisma/migrations/20261118140000_p1_comments_activities/migration.sql",
    "utf8",
  );
  return (
    migration.includes('CREATE TABLE IF NOT EXISTS "DocumentComment"') &&
    migration.includes('CREATE TABLE IF NOT EXISTS "DocumentActivity"') &&
    migration.includes('"authorId"')
  );
})());
