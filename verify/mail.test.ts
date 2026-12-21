/**
 * 发信通道守卫（src/lib/mail.ts）。
 *
 * 覆盖：
 *   1. 通道选择：Resend 优先；SMTP 三件套齐全才算可用，半套不算；都没配返回 null；
 *   2. 静态接线：魔法链接与协作摘要共用 sendMail（不各写一份 Resend fetch）；
 *   3. env 启动校验认 SMTP 三件套。
 */
import { readFileSync } from "node:fs";

import { check, withEnv } from "./_harness";
import { configuredMailChannel, sendMail } from "../src/lib/mail";

const noMailEnv = {
  RESEND_API_KEY: undefined,
  SMTP_HOST: undefined,
  SMTP_PORT: undefined,
  SMTP_USER: undefined,
  SMTP_PASS: undefined,
  MAGIC_LINK_FROM: undefined,
};

const smtpEnv = {
  ...noMailEnv,
  SMTP_HOST: "smtp.qq.com",
  SMTP_PORT: "465",
  SMTP_USER: "tester@qq.com",
  SMTP_PASS: "auth-code-not-password",
};

const none = await withEnv(noMailEnv, async () => ({
  channel: configuredMailChannel(),
  sent: await sendMail({ to: "x@y.z", subject: "s", html: "<p>x</p>" }),
}));
check(
  "未配任何发信通道 → configuredMailChannel() = null，sendMail 不发信返回 null",
  none.channel === null && none.sent === null,
  `channel=${String(none.channel)} sent=${String(none.sent)}`,
);

check(
  "SMTP 三件套齐全 → 通道为 smtp",
  withEnv(smtpEnv, () => configuredMailChannel()) === "smtp",
);

check(
  "SMTP 半套配置不算可用（缺 HOST 或 PASS 都回落 null）",
  withEnv({ ...smtpEnv, SMTP_HOST: undefined }, () => configuredMailChannel()) === null &&
    withEnv({ ...smtpEnv, SMTP_PASS: undefined }, () => configuredMailChannel()) === null &&
    withEnv({ ...smtpEnv, SMTP_USER: undefined }, () => configuredMailChannel()) === null,
);

check(
  "Resend 与 SMTP 同时配置时优先 Resend",
  withEnv({ ...smtpEnv, RESEND_API_KEY: "re_test" }, () => configuredMailChannel()) === "resend",
);

const mailSrc = readFileSync("src/lib/mail.ts", "utf8");
check(
  "SMTP 走 nodemailer：465 端口 SSL、默认端口 465、带超时",
  mailSrc.includes('import nodemailer from "nodemailer"') &&
    mailSrc.includes("nodemailer.createTransport") &&
    mailSrc.includes("secure: port === 465") &&
    mailSrc.includes('process.env.SMTP_PORT || 465') &&
    mailSrc.includes("connectionTimeout"),
);

const authSrc = readFileSync("src/lib/auth.ts", "utf8");
check(
  "魔法链接改走共享 sendMail（不再自己 fetch Resend）",
  authSrc.includes('from "@/lib/mail"') &&
    authSrc.includes("await sendMail(") &&
    !authSrc.includes("api.resend.com"),
);

const digestSrc = readFileSync("src/lib/documents/email-digest.ts", "utf8");
check(
  "协作摘要改走共享 sendMail（不再自己 fetch Resend）",
  digestSrc.includes('from "@/lib/mail"') &&
    digestSrc.includes("await sendMail(") &&
    !digestSrc.includes("api.resend.com"),
);

const envSrc = readFileSync("src/lib/env.ts", "utf8");
check(
  "env 启动校验认 SMTP 三件套（缺通道时提示两种通道）",
  envSrc.includes("SMTP_HOST") &&
    envSrc.includes("SMTP_USER") &&
    envSrc.includes("SMTP_PASS") &&
    envSrc.includes("未配置发信通道"),
);
