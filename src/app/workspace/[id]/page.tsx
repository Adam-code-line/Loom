import { redirect } from "next/navigation";

import { WorkspaceShell } from "@/components/workspace/WorkspaceShell";
import { prisma } from "@/lib/db";
import { sessionUser } from "@/lib/session";
import { toArtifact } from "@/lib/db-mappers";

/**
 * 工件精修工作台 /workspace/[id]
 *
 * 在服务端把工件查出来作为种子传给客户端：首屏 HTML 里就带了真实内容，
 * 不会先闪一帧"正在载入"。客户端之后接手本地缓存与自动保存。
 *
 * 查不到时**不**调 notFound()，而是把 null 传下去——
 * WorkspaceShell 里已经有一个更合适的空状态："没有找到这个工件 + 新建工件"，
 * 那是用户在中断流程（比如删掉后按后退）时真正需要的出口，比一个 404 页有用。
 */
export const dynamic = "force-dynamic";

export default async function WorkspacePage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // 归属过滤：别人的工件按"不存在"走空状态（不暴露存在性）。
  // 会话失效 → 送登录页而非 404（可恢复；middleware 只探 cookie 存在性）。
  const user = await sessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(`/workspace/${id}`)}`);
  const row = await prisma.artifact.findFirst({ where: { id, ownerId: user.id } });

  return (
    <WorkspaceShell
      artifactId={id}
      initialArtifact={row ? toArtifact(row) : null}
    />
  );
}
