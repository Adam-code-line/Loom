import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";
import { maybeSendDigestEmail } from "@/lib/documents/email-digest";

/**
 * 协作活动流写入（docs/03-文档系统与协作/团队协作方案.md §5.2，P1）。
 *
 * 唯一的写入口：各真实写入点（授/撤共享、发评论、接收者编辑落库、
 * @ 提及、标记 resolved）**顺手**调一行——与"派生数据在写入点一起算"
 * 同一哲学，没有后台扫表的另一个系统。
 *
 * 收敛细节：
 *   - actor 自己不给自己的动作发通知（target === actor 跳过）；
 *   - 同一 target 同一文档的重复通知由调用方去重（这里只做单行写入）；
 *   - 活动行随文档删除级联消失，无清理负担。
 */

export type ActivityType =
  "shared" | "revoke" | "comment" | "edit" | "mention" | "resolve" | "agent";

export interface NotifyInput {
  type: ActivityType;
  documentId: string;
  /** 谁做的 */
  actorId: string;
  /** 给谁看的 */
  targetId: string;
  /** JSON 负载：评论摘要、块定位等（对象 → JSON 字符串存 payload 列） */
  payload?: Record<string, unknown>;
}

export async function notifyActivity(input: NotifyInput): Promise<void> {
  if (input.targetId === input.actorId) return;
  try {
    await prisma.documentActivity.create({
      data: {
        type: input.type,
        documentId: input.documentId,
        actorId: input.actorId,
        targetId: input.targetId,
        payload: JSON.stringify(input.payload ?? {}),
      },
    });
  } catch (e) {
    // 活动流是旁路：写失败不阻塞主写入点，但必须留痕（可观测性规矩）。
    logEvent("collab.activity_write_failed", {
      type: input.type,
      documentId: input.documentId,
      reason: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
  }
  // 邮件摘要（批次④）：mention / comment 触达式防抖，一小时一封；未配
  // Key 静默跳过。fire-and-forget——不等它，主链路延迟零感知。
  if (input.type === "mention" || input.type === "comment") {
    void maybeSendDigestEmail(input.targetId);
  }
}

/** 批量版：多个 target 一句话发完（如 @ 多人）。 */
export async function notifyActivities(inputs: NotifyInput[]): Promise<void> {
  await Promise.all(inputs.map(notifyActivity));
}

/**
 * 协作活动 → 一句人话（铃铛列表行）。纯函数，服务端拼好再下发，前端不做
 * id 猜谜。原 ActivityBell.typeLabel 的口径收敛到这里——ActivityBell 移除后
 * 此处是唯一来源，改文案只改一处。
 */
export function buildActivityText(type: string, actor: string, docTitle: string): string {
  const where = `《${docTitle}》`;
  switch (type) {
    case "shared":
      return `${actor} 把 ${where} 共享给了你`;
    case "revoke":
      return `${actor} 撤回了你对 ${where} 的访问`;
    case "comment":
      return `${actor} 评论了 ${where}`;
    case "mention":
      return `${actor} 在 ${where} 的评论里提到了你`;
    case "edit":
      return `${actor} 编辑了 ${where}`;
    case "resolve":
      return `${actor} 处理了你在 ${where} 的评论`;
    case "agent":
      return `${actor} 的 Agent 在 ${where} 留下了建议`;
    default:
      return `${actor} 在 ${where} 有新动态`;
  }
}
