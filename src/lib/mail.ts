/**
 * 邮件发送唯一出口：魔法链接（src/lib/auth.ts）与协作摘要（documents/email-digest.ts）共用。
 *
 * 通道优先级（读 process.env，启动校验见 src/lib/env.ts）：
 *   1. RESEND_API_KEY → Resend REST API（正式通道，需要已验证域名）；
 *   2. SMTP_HOST + SMTP_USER + SMTP_PASS → SMTP（nodemailer；无域名阶段的过渡通道，
 *      QQ 邮箱：smtp.qq.com:465 + 授权码，SMTP_PASS 不是登录密码，SMTP_PORT 默认 465 SSL）；
 *   3. 都没配 → configuredMailChannel() 返回 null，由调用方决定降级
 *      （魔法链接：打日志；协作摘要：静默跳过）。
 *
 * 发件人：MAGIC_LINK_FROM 优先；Resend 默认 onboarding@resend.dev，
 * SMTP 默认 `Loom <SMTP_USER>`（QQ 邮箱要求 From 地址与登录账号一致）。
 */
import nodemailer from "nodemailer";

export type MailChannel = "resend" | "smtp";

export interface MailMessage {
  to: string;
  subject: string;
  html: string;
}

/** 当前可用的发信通道；未配置任何通道返回 null（调用方自行降级）。 */
export function configuredMailChannel(): MailChannel | null {
  if (process.env.RESEND_API_KEY) return "resend";
  if (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS) return "smtp";
  return null;
}

/**
 * 发一封 HTML 邮件，返回实际走的通道；未配置通道返回 null（不发）。
 * 发送失败抛错（附通道与原因），由调用方决定是否降级 / 留痕。
 */
export async function sendMail(msg: MailMessage): Promise<MailChannel | null> {
  const channel = configuredMailChannel();
  if (!channel) return null;

  if (channel === "resend") {
    const from = process.env.MAGIC_LINK_FROM || "Loom <onboarding@resend.dev>";
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ from, to: msg.to, subject: msg.subject, html: msg.html }),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`邮件发送失败（Resend ${res.status}）：${body.slice(0, 200)}`);
    }
    return channel;
  }

  const user = process.env.SMTP_USER as string;
  const port = Number(process.env.SMTP_PORT || 465);
  const transporter = nodemailer.createTransport({
    host: process.env.SMTP_HOST,
    port,
    secure: port === 465,
    auth: { user, pass: process.env.SMTP_PASS },
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 15_000,
  });
  try {
    await transporter.sendMail({
      from: process.env.MAGIC_LINK_FROM || `Loom <${user}>`,
      to: msg.to,
      subject: msg.subject,
      html: msg.html,
    });
  } catch (err) {
    throw new Error(
      `邮件发送失败（SMTP ${process.env.SMTP_HOST}:${port}）：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return channel;
}
