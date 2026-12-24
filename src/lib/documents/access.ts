import { Prisma } from "@prisma/client";

import { prisma } from "@/lib/db";

/**
 * 文档可见性谓词（docs/03-文档系统与协作/团队协作方案.md §四，P0 的核心）。
 *
 * 一条谓词管住所有读路径：`ownerId = 我 OR 存在 role 达标的 DocumentShare
 * （授给我本人 OR 授给我所在的某个团队）`。语义要点：
 *
 *   - **谓词进查询，禁止"先查后判"**（§4.2 硬规矩）——分页/计数/topK 必须
 *     在可见集内取满，否则会把别人私有的高分块白白占掉名额，还向接收者
 *     泄漏"存在一条看不见的相关文档"这一信息本身；
 *   - **角色偏序**：edit ⊇ comment ⊇ view，`rolesAtLeast` 负责展开；
 *   - **"无权 = 不存在"**：项目惯例无 403，查不到一律 404（§九验收同口径）；
 *   - 所有者永远顶格（最高权限），与 DocumentShare 无关；
 *   - 团队解散后 organization 行消失，子查询/`in` 天然查无 → 不可见，
 *     悬空授权行由一次性清理脚本处理，不阻塞。
 *
 * 两个签名，一个语义：
 *   - `docVisibleWhere` → 拼进 Prisma `where`（列表/详情/findMany）；
 *   - `docVisibleSql`   → 原生 SQL 片段（retrieval/recall.ts / retrieval/vector-store.ts）。
 *
 * Prisma where 表达不了 EXISTS 子查询，团队 id 由 `loadVisibility` 预取
 * （一次 findMany，随请求走）；原生 SQL 版直接用子查询，不需要预取。
 */

export type ShareRole = "view" | "comment" | "edit";

const ROLE_ORDER: readonly ShareRole[] = ["view", "comment", "edit"];

/** 角色偏序展开：view → [view, comment, edit]，edit → [edit]。 */
export function rolesAtLeast(need: ShareRole): ShareRole[] {
  return ROLE_ORDER.slice(ROLE_ORDER.indexOf(need));
}

/** 校验来自客户端的 role 值（授共享路由的入参闸门）。 */
export function isShareRole(value: unknown): value is ShareRole {
  return value === "view" || value === "comment" || value === "edit";
}

/** 一个用户的可见性上下文：本人 id + 所在团队的 id 集合。 */
export interface Visibility {
  userId: string;
  teamIds: string[];
}

/**
 * 查看者在这篇文档上的**有效角色**（UI 收敛用，P1）：
 * owner 顶格；否则取其 user/team 授权里最宽的一档；无授权 = null。
 *
 * 注意分工：**权限闸门永远在谓词/路由层**（§4.2），这个函数只回答
 * "页面该渲染哪些控件"——服务端不信任它的结果，点了不该点的按钮照样 404。
 */
export type EffectiveRole = "owner" | ShareRole;

/**
 * PATCH 可写的字段（主流程审查 M2）。
 * `Record<PatchField, …>` 穷尽：新增 PATCH 字段不登记就编译报错（§7.2-16）。
 */
export type PatchField =
  | "title"
  | "content"
  | "pinned"
  | "inbox"
  | "folderId"
  | "tags"
  | "summary"
  | "docKind";

/**
 * PATCH 字段授权表（主流程审查 M2，2026-12-14 拍板）：
 *
 *   - `edit` 档接收者只能共同编辑**标题与正文**（协作语义）；
 *   - 置顶 / 草稿状态 / 文件夹 / 标签 / 摘要 / 类型是**个人整理视图**，
 *     只有 owner 能写（团队协作方案 §3.2：接收者不落库、不动别人的整理视图）。
 */
export const PATCH_FIELD_SCOPE: Record<PatchField, "owner" | "edit"> = {
  title: "edit",
  content: "edit",
  pinned: "owner",
  inbox: "owner",
  folderId: "owner",
  tags: "owner",
  summary: "owner",
  docKind: "owner",
};

/** 该角色能不能写这个字段：scope=edit 时 owner/edit 都行，scope=owner 时仅 owner。 */
export function canPatchField(role: EffectiveRole, field: PatchField): boolean {
  const need = PATCH_FIELD_SCOPE[field];
  return need === "edit" ? role === "owner" || role === "edit" : role === "owner";
}

export async function effectiveDocRole(
  v: Visibility,
  documentId: string,
  ownerId: string,
): Promise<EffectiveRole | null> {
  if (ownerId === v.userId) return "owner";
  const shares = await prisma.documentShare.findMany({
    where: {
      documentId,
      OR: [
        { subjectType: "user", subjectId: v.userId },
        { subjectType: "team", subjectId: { in: v.teamIds } },
      ],
    },
    select: { role: true },
  });
  if (shares.length === 0) return null;
  // 本人 + 多团队叠加授权时取最宽的一档（偏序最大值）。
  return shares.reduce<ShareRole>(
    (best, s) =>
      ROLE_ORDER.indexOf(s.role as ShareRole) > ROLE_ORDER.indexOf(best)
        ? (s.role as ShareRole)
        : best,
    "view",
  );
}

/** 预取团队 id（Prisma 路需要；SQL 路用子查询，不经过这里）。 */
export async function loadVisibility(userId: string): Promise<Visibility> {
  const memberships = await prisma.member.findMany({
    where: { userId },
    select: { organizationId: true },
  });
  return { userId, teamIds: memberships.map((m) => m.organizationId) };
}

/**
 * 可见性 where（Prisma 路）：详情读取 / 文档页 / 组包取行 / 相关文档……
 * need = "view" 默认；写路径传 "edit"（方案 §4.3）。
 */
export function docVisibleWhere(
  v: Visibility,
  need: ShareRole = "view",
): Prisma.DocumentWhereInput {
  return {
    OR: [
      { ownerId: v.userId },
      {
        shares: {
          some: {
            role: { in: rolesAtLeast(need) },
            OR: [
              { subjectType: "user", subjectId: v.userId },
              // teamIds 为空数组时 `in: []` 恒为 false——没进任何团队就没有团队授权。
              { subjectType: "team", subjectId: { in: v.teamIds } },
            ],
          },
        },
      },
    ],
  };
}

/**
 * 可见性 SQL 片段（原生 SQL 路）：词法检索与 pgvector 检索的 WHERE 追加项。
 * alias 默认主查询里的表名；vector 路的 Document 别名是 `d`，传 `"d"`。
 * 团队走子查询（方案 §4.1 的 SQL 形态），不依赖预取。
 */
export function docVisibleSql(
  userId: string,
  need: ShareRole = "view",
  alias = '"Document"',
): Prisma.Sql {
  const roles = rolesAtLeast(need)
    .map((r) => Prisma.sql`${r}`)
    .reduce((acc, cur, i) => (i === 0 ? cur : Prisma.sql`${acc}, ${cur}`));
  // 标识符必须内联：Prisma.sql 的 ${} 插值一律参数化，别名进占位符会生成
  // `$1."ownerId"` 这种非法 SQL——所以走 Prisma.raw（调用方只传白名单形式
  // 的 `"Document"` / `"d"`，不接受用户输入）。
  const ident = Prisma.raw(alias);
  return Prisma.sql`(${ident}."ownerId" = ${userId}
    OR EXISTS (
      SELECT 1 FROM "DocumentShare" s
      WHERE s."documentId" = ${ident}."id"
        AND s."role" IN (${roles})
        AND ( (s."subjectType" = 'user' AND s."subjectId" = ${userId})
           OR (s."subjectType" = 'team' AND s."subjectId" IN
                (SELECT "organizationId" FROM "Member" WHERE "userId" = ${userId})) )
    ))`;
}

/**
 * 「与我共享」反查 where：授给我或我的团队、且**不是我的**文档
 * （自己共享给自己的条目没有意义——它本来就在"全部文档"里）。
 */
export function sharedWithMeWhere(v: Visibility): Prisma.DocumentWhereInput {
  return {
    ownerId: { not: v.userId },
    shares: {
      some: {
        OR: [
          { subjectType: "user", subjectId: v.userId },
          { subjectType: "team", subjectId: { in: v.teamIds } },
        ],
      },
    },
  };
}

/** 一批文档 id 里**当前可见**的标题：提案目标文档用（§七：撤权后标题也不露）。 */
export async function loadVisibleDocTitles(
  v: Visibility,
  ids: string[],
): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.document.findMany({
    where: { AND: [{ id: { in: ids } }, docVisibleWhere(v)] },
    select: { id: true, title: true },
  });
  return new Map(rows.map((row) => [row.id, row.title]));
}

/**
 * 同上的带正文版本：提案行要展示目标文档片段。
 * 今天页 / 任务台 / 任务详情共用这两份实现，不要各自拼 `AND + docVisibleWhere`。
 */
export async function loadVisibleDocSnippets(
  v: Visibility,
  ids: string[],
): Promise<Map<string, { id: string; title: string; content: string }>> {
  if (ids.length === 0) return new Map();
  const rows = await prisma.document.findMany({
    where: { AND: [{ id: { in: ids } }, docVisibleWhere(v)] },
    select: { id: true, title: true, content: true },
  });
  return new Map(rows.map((row) => [row.id, row]));
}
