/**
 * 邮件入库 D3 的守卫（docs/05-对话与Agent/外部内容投递入口方案.md §七）。
 *
 *   npx vitest run verify/inbox-mail.test.ts
 *
 * 锁四件事：
 *   1. 纯函数：自动回复判定、Message-ID 幂等、正文选择、远程图片中和、截断；
 *   2. worker 关键路径静态扫描：UNSEEN 轮询、标记已读/移动、限次、无凭据落日志；
 *   3. 复用共享内核与既有 HTML→Markdown（不引第二套转换器）；
 *   4. 依赖与入口接线（imapflow / mailparser / pnpm inbox:mail）。
 */
import { readFileSync } from "node:fs";

import { check } from "./_harness";
import {
  emailBodyToMarkdown,
  emailContentHeader,
  emailExternalId,
  emailTitle,
  isAutoSubmitted,
  neutralizeRemoteImages,
  truncateEmailBody,
} from "../src/lib/inbox/email";
import { CONTENT_MAX_CHARS } from "../src/lib/limits";
import { IMPORT_FILE_MAX } from "../src/lib/wiki/import-md";

/* ── 1. 自动回复过滤 ───────────────────────────────────────── */

check("Auto-Submitted: no 不算自动回复", !isAutoSubmitted({ autoSubmitted: "no" }));
check("Auto-Submitted: auto-replied 跳过", isAutoSubmitted({ autoSubmitted: "auto-replied" }));
check("Auto-Submitted: auto-generated 跳过", isAutoSubmitted({ autoSubmitted: "auto-generated" }));
check("X-Auto-Response-Suppress 非 no 跳过", isAutoSubmitted({ autoResponseSuppress: "All" }));
check("Precedence: auto_reply 跳过", isAutoSubmitted({ precedence: "auto_reply" }));
check("Precedence: bulk（newsletter）不拦", !isAutoSubmitted({ precedence: "bulk" }));
check("没有任何头不拦", !isAutoSubmitted({}));

/* ── 2. 幂等键 ─────────────────────────────────────────────── */

const idA = emailExternalId("<ABC@mail.example.com>", {});
const idB = emailExternalId("abc@mail.example.com", {});
check("Message-ID 去尖括号 / 忽略大小写", idA === idB && idA.startsWith("email:"));
check(
  "不同 Message-ID 不同键",
  emailExternalId("<a@x>", {}) !== emailExternalId("<b@x>", {}),
);
const fallbackInput = { from: "a@x", date: new Date("2026-12-08T00:00:00Z"), subject: "标题" };
check(
  "缺失 Message-ID 时回退 from+date+subject",
  emailExternalId(undefined, fallbackInput) === emailExternalId(null, fallbackInput) &&
    emailExternalId(undefined, fallbackInput).startsWith("email:"),
);
check(
  "回退键对任一字段变化敏感",
  emailExternalId(undefined, fallbackInput) !==
    emailExternalId(undefined, { ...fallbackInput, subject: "另一封" }),
);

/* ── 3. 正文选择与图片中和 ─────────────────────────────────── */

check(
  "优先 text/plain（存在时不做 HTML 转换）",
  emailBodyToMarkdown({ text: "纯文本正文", html: "<p>HTML 正文</p>" }) === "纯文本正文",
);
check("只有空白 text 时退回 HTML", emailBodyToMarkdown({ text: "   ", html: "<p>HTML 正文</p>" }) === "HTML 正文");
check("两者都空返回空串", emailBodyToMarkdown({}) === "");

const neutralized = neutralizeRemoteImages(
  '<p>正文</p><img src="https://tracker.example.com/pixel.gif"><img src="cid:a" alt="示意图">',
);
check("远程图片转文本占位（防追踪像素）", neutralized.includes("【图片】") && !neutralized.includes("<img"));
check("有 alt 时保留图片语义", neutralized.includes("【图片：示意图】"));
check(
  "HTML 正文转 Markdown 且不含图片链接",
  (() => {
    const md = emailBodyToMarkdown({
      html: '<h2>标题</h2><p>段落</p><img src="https://x.test/a.png" alt="图">',
    });
    return md.includes("## 标题") && md.includes("【图片：图】") && !md.includes("x.test/a.png");
  })(),
);

/* ── 4. 截断与出处/标题 ───────────────────────────────────── */

const huge = "字".repeat(CONTENT_MAX_CHARS + 100);
const cut = truncateEmailBody(huge);
check(
  "超长正文截断且不超上限（注明已截断）",
  cut.truncated && cut.content.length <= CONTENT_MAX_CHARS && cut.content.includes("已截断"),
);
check("未超长原样返回", !truncateEmailBody("短正文").truncated);
check(
  "正文上限与 IMPORT_FILE_MAX 同口径",
  CONTENT_MAX_CHARS === IMPORT_FILE_MAX && CONTENT_MAX_CHARS === 512 * 1024,
);

const header = emailContentHeader("张三 <a@b.com>", new Date("2026-12-08T10:00:00Z"));
check("出处行含来源与日期", header.startsWith("> 邮件") && header.includes("a@b.com") && header.includes("2026-12-08"));

check("标题取主题并压空白", emailTitle("  一封   邮件 ", "") === "一封 邮件");
check("无主题时回退正文首行", emailTitle("", "# 正文标题") === "正文标题");
check("标题截 60 字", emailTitle("长".repeat(100), "").length === 60);

/* ── 5. worker 关键路径（静态扫描） ────────────────────────── */

const src = readFileSync("scripts/inbox-mail.ts", "utf8");
check("只轮询 UNSEEN（seen: false）", src.includes("seen: false"));
check(
  "成功后标记已读 / 移入文件夹",
  src.includes('messageFlagsAdd(String(uid), ["\\\\Seen"]') && src.includes("messageMove(String(uid), config.folder"),
);
check("幂等键来自 Message-ID", src.includes("emailExternalId(parsed.messageId"));
check("自动回复被过滤", src.includes("isAutoSubmitted"));
check("附件忽略但留日志", src.includes("附件已忽略"));
check("失败限次后跳过（不无限重试）", src.includes("MAX_FAILURES") && src.includes("已跳过"));
check("复用共享入库内核（sourceType=email）", src.includes("ingestInboxContent") && src.includes('sourceType: "email"'));
check(
  "复用统一 HTML→Markdown（无第二套转换器）",
  src.includes("@/lib/inbox/email") &&
    readFileSync("src/lib/inbox/email.ts", "utf8").includes('from "@/lib/wiki/markdown"') &&
    !readFileSync("src/lib/inbox/email.ts", "utf8").includes("TurndownService"),
);
check("env 加载先于应用模块 import（动态 import db/kernel）", src.indexOf("loadEnvFile") < src.indexOf('await import("@/lib/db")'));
check(
  "凭据不落日志（只打印主机与邮箱名）",
  !/console\.\w+\([^)]*config\.pass/.test(src) &&
    !src.includes("LOOM_INBOX_IMAP_PASS="),
);
check(
  "依赖与入口接线",
  readFileSync("package.json", "utf8").includes('"inbox:mail"') &&
    readFileSync("package.json", "utf8").includes('"imapflow"') &&
    readFileSync("package.json", "utf8").includes('"mailparser"'),
);
