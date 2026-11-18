import { prisma } from "@/lib/db";
import { logEvent } from "@/lib/observability";

/**
 * 协作邮件摘要（团队协作方案 §5.2，P1 批次④）。
 *
 * 口径（方案 §五定案）：
 *   - **只对 mention / 新评论**发信——shared/edit/resolve 这些靠铃铛就够，
 *     全发等于邮件轰炸；
 *   - **防抖：同一收件人一小时最多一封**——触达时把当前未读的评论/提及
 *     合并成一封摘要发出去，窗口内的后续事件攒着，下一封一起带；
 *   - **未配 RESEND_API_KEY 时静默跳过**（与魔法链接同一降级策略：
 *     开发环境打日志看效果，生产直接跳过）；
 *   - 发送成功 / 失败 / 跳过都 logEvent 留痕（可观测性规矩）。
 *
 * 防抖窗口的状态存**进程内 Map**（与 §6.2 presence 同一成立条件：单实例）。
 * 重启会重置窗口——最坏情况是重启后多发一封，不会丢邮件（未读活动在库里）；
 * 多实例部署时每实例各有一个窗口，同一收件人可能收两封——部署规模变大的
 * 那天，把窗口状态挪进数据库（一个 User 列）再谈，现在不值得为一封邮件加表。
 */

const DIGEST_WINDOW_MS = 60 * 60 * 1000; // 一小时一封
const MAX_LINES = 10; // 摘要最多列 10 条，多的用"等 N 条"带过

/** userId → 上次发信时刻（进程内防抖窗口）。 */
const lastSentAt = new Map<string, number>();

interface DigestLine {
  actor: string;
  docTitle: string;
  excerpt: string;
  mentioned: boolean;
  createdAt: number;
}

function buildHtml(lines: DigestLine[]): string {
  const rows = lines
    .slice(0, MAX_LINES)
    .map(
      (l) =>
        `<li style="margin:4px 0;color:#374151">${l.mentioned ? "<b>提到了你</b> · " : ""}${
          l.actor
        } 在《${l.docTitle}》：${l.excerpt}</li>`,
    )
    .join("");
  const more =
    lines.length > MAX_LINES ? `<p style="color:#6b7280">…以及另外 ${lines.length - MAX_LINES} 条动态</p>` : "";
  return `<div style="font-family:system-ui,sans-serif;font-size:14px">
  <p>你在 Loom 的协作文档里有新动态：</p>
  <ul style="padding-left:20px">${rows}</ul>
  ${more}
  <p style="color:#9ca3af;font-size:12px">一小时内最多收到一封摘要；登录 Loom 可查看全部评论与文档。</p>
</div>`;
}

/** 给一个用户发"未读评论/提及"摘要邮件。事件触达式：在 notifyActivity 成功后调。 */
export async function maybeSendDigestEmail(targetId: string): Promise<void> {
  try {
    const last = lastSentAt.get(targetId) ?? 0;
    if (Date.now() - last < DIGEST_WINDOW_MS) return; // 窗口内：攒着，下一封一起带

    // 只挑 comment / mention 两类未读（方案口径），旧的已读不重复打扰。
    const unread = await prisma.documentActivity.findMany({
      where: { targetId, readAt: null, type: { in: ["comment", "mention"] } },
      orderBy: { createdAt: "desc" },
      take: 50,
      select: { actorId: true, documentId: true, payload: true, type: true, createdAt: true },
    });
    if (unread.length === 0) return;

    const [target, actors, docs] = await Promise.all([
      prisma.user.findUnique({ where: { id: targetId }, select: { email: true, name: true } }),
      prisma.user.findMany({
        where: { id: { in: [...new Set(unread.map((a) => a.actorId))] } },
        select: { id: true, name: true, email: true },
      }),
      prisma.document.findMany({
        where: { id: { in: [...new Set(unread.map((a) => a.documentId))] } },
        select: { id: true, title: true },
      }),
    ]);
    if (!target?.email) return;

    const nameById = new Map(actors.map((u) => [u.id, u.name || u.email || "（用户已注销）"]));
    const titleById = new Map(docs.map((d) => [d.id, d.title]));
    const lines: DigestLine[] = unread.map((a) => {
      let payload: { excerpt?: string } = {};
      try {
        payload = JSON.parse(a.payload) as { excerpt?: string };
      } catch {
        /* payload 损坏按空摘要降级 */
      }
      return {
        actor: nameById.get(a.actorId) ?? "（用户已注销）",
        docTitle: titleById.get(a.documentId) ?? "（文档已删除）",
        excerpt: (payload.excerpt ?? "").slice(0, 120),
        mentioned: a.type === "mention",
        createdAt: a.createdAt.getTime(),
      };
    });

    const resendKey = process.env.RESEND_API_KEY;
    if (!resendKey) {
      // 与魔法链接同一降级策略：没配 Key 就不发，不打扰、不报错。
      logEvent("collab.email_digest_skipped", { targetId, reason: "RESEND_API_KEY 未配置" });
      return;
    }

    const from = process.env.MAGIC_LINK_FROM || "Loom <onboarding@resend.dev>";
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: target.email,
        subject: `Loom 协作动态：${lines.length} 条新评论${lines.some((l) => l.mentioned) ? "（含 @ 你）" : ""}`,
        html: buildHtml(lines),
      }),
    });
    if (!res.ok) {
      throw new Error(`Resend HTTP ${res.status}`);
    }

    lastSentAt.set(targetId, Date.now());
    logEvent("collab.email_digest_sent", { targetId, lines: lines.length });
  } catch (e) {
    // 邮件是旁路中的旁路：失败绝不影响评论/活动主链路，但必须留痕。
    logEvent("collab.email_digest_failed", {
      targetId,
      reason: e instanceof Error ? e.message.slice(0, 200) : String(e),
    });
  }
}
