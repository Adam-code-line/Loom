/**
 * 监控告警邮件 CLI（供 ops/monitor/*.sh 调用）：复用 src/lib/mail.ts 的唯一发信出口，
 * 不另写一套 SMTP/Resend 逻辑（部署规范化 §4.10）。
 *
 *   tsx scripts/send-alert.ts "<主题>" "<正文>"
 *
 * 环境变量：
 *   LOOM_ENV_FILE   env 文件路径（默认 /opt/loom/shared/.env）
 *   LOOM_ALERT_TO   收件人（留空回退 SMTP_USER；再没有则跳过并返回 0）
 */
import dotenv from "dotenv";

import { sendMail } from "../src/lib/mail";

async function main(): Promise<void> {
  const envFile = process.env.LOOM_ENV_FILE || "/opt/loom/shared/.env";
  dotenv.config({ path: envFile, override: false });

  const to = (process.env.LOOM_ALERT_TO || process.env.SMTP_USER || "").trim();
  if (!to) {
    console.error("[loom][alert] 未配置 LOOM_ALERT_TO 且无 SMTP_USER，跳过邮件");
    return;
  }

  const [subject = "[Loom] 告警", ...rest] = process.argv.slice(2);
  const body = rest.join(" ");
  const html = `<pre style="font-family:ui-monospace,Consolas,monospace;white-space:pre-wrap">${body
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")}</pre>`;

  try {
    const channel = await sendMail({ to, subject, html });
    if (!channel) {
      console.error("[loom][alert] 未配置发信通道（Resend / SMTP），跳过邮件");
      return;
    }
    console.log(`[loom][alert] 邮件已发送（${channel}）：${subject} → ${to}`);
  } catch (err) {
    console.error(`[loom][alert] 邮件发送失败：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

void main();
