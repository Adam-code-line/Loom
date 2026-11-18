import { prisma } from "@/lib/db";
import { jsonError, readJson, route } from "@/lib/api";
import { docVisibleWhere, isShareRole, loadVisibility } from "@/lib/documents/access";
import { notifyActivity, notifyActivities } from "@/lib/documents/activity";
import { requireUser } from "@/lib/session";

/**
 * /api/documents/[id]/shares —— 文档共享授权（团队协作方案 §3.3 / §七）。
 *
 *   GET    看这篇共享给了谁（owner 或 edit——能改的人也能管理共享面）
 *   POST   授 / 改共享（**仅 owner**：团队 admin 不能替成员把私有文档共享出去）
 *
 * POST 支持两种授予对象：
 *   - { subjectType: "user", subjectId } 直接给用户 id；
 *   - { subjectType: "user", email }     按邮箱解析（分享面板里输入邮箱的形态）；
 *   - { subjectType: "team", subjectId } 给团队（better-auth organization）。
 * 同一对象同一文档只有一条授权（@@unique），重复授予走 upsert 改 role。
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export const GET = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const vis = await loadVisibility(user.id);
  const doc = await prisma.document.findFirst({
    where: { id, ...docVisibleWhere(vis, "edit") },
    select: { id: true, ownerId: true },
  });
  if (!doc) return jsonError(`文档不存在：${id}`, 404);

  const shares = await prisma.documentShare.findMany({
    where: { documentId: id },
    orderBy: { createdAt: "desc" },
  });

  // 授予对象的名字：user → User.name/email；team → Organization.name。批量解析。
  const userIds = shares.filter((s) => s.subjectType === "user").map((s) => s.subjectId);
  const teamIds = shares.filter((s) => s.subjectType === "team").map((s) => s.subjectId);
  const [users, teams] = await Promise.all([
    userIds.length
      ? prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, name: true, email: true } })
      : Promise.resolve([]),
    teamIds.length
      ? prisma.organization.findMany({ where: { id: { in: teamIds } }, select: { id: true, name: true } })
      : Promise.resolve([]),
  ]);
  const userById = new Map(users.map((u) => [u.id, u]));
  const teamById = new Map(teams.map((t) => [t.id, t]));

  return Response.json({
    isOwner: doc.ownerId === user.id,
    shares: shares.map((s) => {
      const label =
        s.subjectType === "user"
          ? (userById.get(s.subjectId)?.name || userById.get(s.subjectId)?.email || "（用户已注销）")
          : (teamById.get(s.subjectId)?.name ?? "（团队已解散）");
      return { id: s.id, subjectType: s.subjectType, role: s.role, label, createdAt: s.createdAt.getTime() };
    }),
  });
});

export const POST = route(async (req: Request, ctx: Ctx): Promise<Response> => {
  const user = await requireUser(req);
  const { id } = await ctx.params;
  const body = (await readJson(req)) as Partial<{
    subjectType: "user" | "team";
    subjectId: string;
    email: string;
    role: "view" | "comment" | "edit";
  }> | null;

  // 仅 owner（§4.3）：授共享的权力不随文档角色下发。
  const doc = await prisma.document.findUnique({
    where: { id },
    select: { id: true, ownerId: true, title: true },
  });
  if (!doc || doc.ownerId !== user.id) return jsonError(`文档不存在：${id}`, 404);

  if (body?.subjectType !== "user" && body?.subjectType !== "team") {
    return jsonError("subjectType 必须是 user 或 team");
  }
  if (!isShareRole(body.role)) return jsonError("role 必须是 view / comment / edit 之一");

  // 解析授予对象：用户可给 id 或邮箱；团队必须已存在。
  let subjectId = typeof body.subjectId === "string" ? body.subjectId : "";
  if (body.subjectType === "user" && typeof body.email === "string" && body.email.trim()) {
    const target = await prisma.user.findUnique({
      where: { email: body.email.trim().toLowerCase() },
      select: { id: true },
    });
    if (!target) return jsonError("没有找到这个邮箱对应的用户（对方需要先注册登录过一次）", 400);
    subjectId = target.id;
  }
  if (body.subjectType === "team") {
    const team = subjectId
      ? await prisma.organization.findUnique({ where: { id: subjectId }, select: { id: true } })
      : null;
    if (!team) return jsonError("团队不存在或已解散", 400);
  }
  if (!subjectId) return jsonError("缺少授予对象（subjectId 或 email）");

  // 新授 vs 改档：活动只发"新授"（改档不重复吵接收者，面板里看得到新档位）。
  const existed = await prisma.documentShare.findUnique({
    where: {
      documentId_subjectType_subjectId: { documentId: id, subjectType: body.subjectType, subjectId },
    },
    select: { id: true },
  });

  const share = await prisma.documentShare.upsert({
    where: {
      documentId_subjectType_subjectId: { documentId: id, subjectType: body.subjectType, subjectId },
    },
    update: { role: body.role },
    create: {
      documentId: id,
      subjectType: body.subjectType,
      subjectId,
      role: body.role,
      grantedById: user.id,
    },
  });

  // 活动流（§5.2 写入点）：user 对象直接通知本人；team 对象通知**全体在队
  // 成员**（他们从此都能看到这篇文档）。改档不通知。
  if (!existed) {
    const payload = { role: body.role, docTitle: doc.title };
    if (body.subjectType === "user") {
      await notifyActivity({
        type: "shared",
        documentId: id,
        actorId: user.id,
        targetId: subjectId,
        payload,
      });
    } else {
      const members = await prisma.member.findMany({
        where: { organizationId: subjectId },
        select: { userId: true },
      });
      await notifyActivities(
        members
          .filter((m) => m.userId !== user.id)
          .map((m) => ({
            type: "shared" as const,
            documentId: id,
            actorId: user.id,
            targetId: m.userId,
            payload,
          })),
      );
    }
  }

  return Response.json(
    { share: { id: share.id, subjectType: share.subjectType, role: share.role } },
    { status: 201 },
  );
});
