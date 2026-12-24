/**
 * 团队协作 P0 的守卫（docs/03-文档系统与协作/团队协作方案.md §四/§九）。
 *
 *   npx vitest run verify/team-collab.test.ts
 *
 * 锁三件事：
 *   1. **谓词语义**（纯函数断言，不连库）：角色偏序展开；docVisibleSql 的
 *      SQL 文本含 DocumentShare EXISTS 子查询（user + team 双路、role IN
 *      展开、别名可换）；docVisibleWhere / sharedWithMeWhere 的 Prisma 结构；
 *   2. **六条读路径过闸静态扫描**（§4.2"新增读路径必须带谓词"的系统性
 *      拦截点）：详情 API / 文档页 RSC / 词法检索 / 向量检索（双路）/
 *      上下文注入链 / 相关文档 / 版本 / 发布 / 导出，全部引用谓词函数；
 *   3. **个人视图不被污染**（§3.2 接收者视角）：/docs 主列表与个人检索
 *      仍走裸 ownerId，共享文档只出现在「与我共享」与谓词可见集里。
 */
import { readFileSync } from "node:fs";

import { Prisma } from "@prisma/client";

import { check } from "./_harness";
import {
  docVisibleSql,
  docVisibleWhere,
  isShareRole,
  rolesAtLeast,
  sharedWithMeWhere,
} from "../src/lib/documents/access";

/* ── 1. 谓词语义 ───────────────────────────────────────────── */

check("view 展开为三档", JSON.stringify(rolesAtLeast("view")) === JSON.stringify(["view", "comment", "edit"]));
check("comment 展开为两档", JSON.stringify(rolesAtLeast("comment")) === JSON.stringify(["comment", "edit"]));
check("edit 只含自己", JSON.stringify(rolesAtLeast("edit")) === JSON.stringify(["edit"]));
check("role 白名单拒绝任意字符串", !isShareRole("admin") && isShareRole("comment"));

const sqlView = docVisibleSql("user_a").text;
check("SQL 谓词含 DocumentShare EXISTS 子查询", sqlView.includes("DocumentShare") && sqlView.includes("EXISTS"));
check("SQL 谓词含 user 授予路", sqlView.includes(`"subjectType" = 'user'`));
check("SQL 谓词含 team 子查询（不经预取）", sqlView.includes("FROM \"Member\" WHERE \"userId\""));
// role 值经参数化占位符进 SQL（values 数组），文本里不出现——安全通行的参数化写法。
const viewValues = docVisibleSql("user_a").values as string[];
check(
  "view 的 role IN 展开三档（占位符参数化）",
  JSON.stringify(viewValues) === JSON.stringify(["user_a", "view", "comment", "edit", "user_a", "user_a"]),
);
check(
  "edit 的 role IN 只剩一档",
  JSON.stringify((docVisibleSql("user_a", "edit").values as string[]).slice(0, 2)) ===
    JSON.stringify(["user_a", "edit"]),
);
check("别名可换（向量路的 d）", docVisibleSql("user_a", "view", '"d"').text.includes(`"d"."ownerId"`));
check("ownerId 参数化（不在文本里内联）", !sqlView.includes("user_a"));

const whereView = docVisibleWhere({ userId: "user_a", teamIds: [] });
check("where 谓词是 OR 结构（owner 或共享）", Array.isArray(whereView.OR));
const shareSome = docVisibleWhere({ userId: "user_a", teamIds: ["org_1"] }).OR?.[1] as {
  shares: { some: { role: { in: string[] }; OR: Array<Record<string, unknown>> } };
};
check("共享路 role 按偏序展开", JSON.stringify(shareSome.shares.some.role.in) === JSON.stringify(["view", "comment", "edit"]));
check("共享路含 user + team 双主体", shareSome.shares.some.OR.length === 2);
const editSome = (docVisibleWhere({ userId: "u", teamIds: ["o"] }, "edit").OR?.[1] as typeof shareSome).shares.some;
check("edit 谓词只放行 edit", JSON.stringify(editSome.role.in) === JSON.stringify(["edit"]));

const shared = sharedWithMeWhere({ userId: "user_a", teamIds: [] });
check(
  "「与我共享」= 非本人所有 + 共享到我",
  JSON.stringify(shared.ownerId) === JSON.stringify({ not: "user_a" }) &&
    Boolean((shared.shares as { some?: { OR?: unknown[] } } | undefined)?.some?.OR),
);

/* ── 2. 六条读路径过闸（静态扫描） ─────────────────────────── */
const mustUsePredicate = [
  // 详情读取（API + RSC 两路）
  "src/app/api/documents/[id]/route.ts",
  "src/app/docs/[id]/page.tsx",
  // 词法检索（visibility 分支）
  "src/lib/documents/search.ts",
  // 向量检索（pgvector 主路 + 进程内降级 + 相关文档）
  "src/lib/context/vector-store.ts",
  // 上下文注入链（最容易漏的 #4：AI 把看不见的片段带进对话就是权限泄漏）
  "src/lib/chat/context-pack.ts",
  "src/app/api/documents/[id]/related/route.ts",
  // 写路径族（edit 档）
  "src/app/api/documents/[id]/revisions/route.ts",
  "src/app/api/documents/[id]/publish/route.ts",
  "src/app/api/documents/[id]/export/route.ts",
];
const missing = mustUsePredicate.filter((f) => !readFileSync(f, "utf8").includes("docVisible"));
check(
  `${mustUsePredicate.length} 条读/写路径全部引用可见性谓词`,
  missing.length === 0,
  `未过闸：${missing.join("、")}`,
);
check(
  "chat 注入链用 loadVisibility 预取团队（Prisma 路需要）",
  readFileSync("src/lib/chat/context-pack.ts", "utf8").includes("loadVisibility"),
);
// 接收者视角的入口收敛：来源会话是 owner 私有的（对话始终私有，§3.2），
// 「回到对话」按钮 / 「来源：」行 / 会话标题查询都必须门在 isOwner 后——
// 否则接收者点入口撞"会话不存在"404，标题查询还泄漏 owner 私有会话名。
const docDetailSrc = readFileSync("src/app/docs/[id]/page.tsx", "utf8");
check(
  "文档页来源入口与标题查询仅 owner（doc.sourceConversationId && isOwner）",
  (docDetailSrc.match(/doc\.sourceConversationId && isOwner/g) ?? []).length >= 3,
);

// 写控件按角色收敛（P1）：服务端闸不变，UI 不再渲染会撞 404 的死键。
const editorSrc = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
check(
  "DocEditor readOnly：写入口条件渲染 + canPatch 关闭 + 块透传",
  editorSrc.includes("readOnly = false") &&
    editorSrc.includes("canPatch: !readOnly") &&
    editorSrc.includes("readOnly={readOnly}"),
);
check(
  "access.ts 有 effectiveDocRole（UI 收敛的角色计算，闸门仍在谓词层）",
  readFileSync("src/lib/documents/access.ts", "utf8").includes("effectiveDocRole"),
);
check(
  "文档页角色收敛：标题/正文用 canEdit（edit 档），语义/标签用 isOwner（整理字段）",
  docDetailSrc.includes("effectiveDocRole") &&
    (docDetailSrc.match(/readOnly=\{!canEdit\}/g) ?? []).length >= 2 &&
    docDetailSrc.match(/isOwner=\{isOwner\}/g) !== null,
);
check(
  "PATCH 字段授权表：路由消费 canPatchField，非法字段 422 + 事件（主流程审查 M2）",
  readFileSync("src/lib/documents/access.ts", "utf8").includes("PATCH_FIELD_SCOPE") &&
    readFileSync("src/app/api/documents/[id]/route.ts", "utf8").includes("canPatchField") &&
    readFileSync("src/app/api/documents/[id]/route.ts", "utf8").includes("doc.patch.field_denied"),
);
check(
  "docKind 写入口径：PATCH 用 MANUAL_DOC_KINDS、提案用 AGENT_WRITABLE_DOC_KINDS、签收再校验（M3）",
  readFileSync("src/app/api/documents/[id]/route.ts", "utf8").includes("MANUAL_DOC_KINDS") &&
    // payload schema 在 proposal-defs（proposals.ts 再导出），docKind 白名单仍只有一份。
    readFileSync("src/lib/agent/proposal-defs.ts", "utf8").includes("AGENT_WRITABLE_DOC_KINDS") &&
    readFileSync("src/lib/agent/proposals.ts", "utf8").includes('export * from "./proposal-defs"') &&
    readFileSync("src/lib/agent/review.ts", "utf8").includes("docKind_dropped"),
);
check(
  "DocMoreMenu 置顶/移出草稿/删除门在 isOwner（导出仍 view 可用）",
  readFileSync("src/components/docs/DocMoreMenu.tsx", "utf8").match(/isOwner \?|\bisOwner &&/g) !== null &&
    readFileSync("src/components/docs/DocMoreMenu.tsx", "utf8").includes("isOwner = true"),
);

/* ── 3. 个人视图不被污染 ───────────────────────────────────── */
const listSrc = readFileSync("src/app/api/documents/route.ts", "utf8");
const docsPageSrc = readFileSync("src/app/docs/all/page.tsx", "utf8");
check(
  "个人列表检索仍按 ownerId（可见集谓词不混进个人检索）",
  listSrc.includes("ownerId") && !listSrc.includes("docVisibleWhere") && !listSrc.includes("docVisibleSql"),
);
const docListSrc = readFileSync("src/lib/documents/list.ts", "utf8");
check(
  "/docs/all 主列表仍按 ownerId；共享只经读模型的 sharedWithMeWhere 反查进「与我共享」块",
  docsPageSrc.includes("loadSharedDocs") &&
    !docsPageSrc.includes("docVisibleWhere") &&
    docListSrc.includes("ownerId") &&
    !docListSrc.includes("docVisibleWhere") &&
    docListSrc.includes("sharedWithMeWhere"),
);
check(
  "提案目标文档标题统一走 access.ts 的可见标题查询（撤权语义只有一份）",
  [
    "src/app/today/page.tsx",
    "src/app/today/TasksWorkbench.tsx",
    "src/app/tasks/[id]/page.tsx",
  ].every((path) => {
    const source = readFileSync(path, "utf8");
    return (
      !source.includes("docVisibleWhere") &&
      /loadVisibleDoc(Titles|Snippets)/.test(source) &&
      readFileSync("src/lib/documents/access.ts", "utf8").includes("loadVisibleDocTitles")
    );
  }),
);
check(
  "个人列表不出现「与我共享」反查（它是 /docs 与 /api/shares 的专属）",
  !listSrc.includes("sharedWithMeWhere"),
);

/* ── 附：Prisma where 结构可编译为合法查询参数 ─────────────── */
// 纯构造性断言：docVisibleWhere 的返回值能被 Prisma.DocumentWhereInput 接受
//（编译期已保证），这里锁它确实是 Document 级 where 而不是别的形状。
const probe: Prisma.DocumentWhereInput = docVisibleWhere({ userId: "u", teamIds: ["o"] });
check("谓词返回值是 DocumentWhereInput 形状", Boolean(probe.OR));
