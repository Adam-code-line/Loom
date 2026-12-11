/**
 * 邮件转 Inbox（docs/05-对话与Agent/外部内容投递入口方案.md §七）。
 *
 *   pnpm inbox:mail
 *
 * 单用户自托管形态：一个专用邮箱，所有 UNSEEN 邮件归 LOOM_INBOX_OWNER_EMAIL
 * 对应的用户；成功入库后标记已读（或移入 LOOM_INBOX_FOLDER）。
 *
 * 四条硬约束：
 *   1. 凭据只走环境变量，不落库、不写日志；
 *   2. 幂等以 Message-ID 为准（缺失时回退 from+date+subject），重复邮件的重连
 *      不会产生第二份草稿；
 *   3. 自动回复过滤 + 正文截断 + 远程图片占位（防环、防追踪像素）；
 *   4. 失败保留未读并限次重试，达到上限后跳过并留日志（不无限打转）。
 */

import { readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

import { ImapFlow } from "imapflow";
import { simpleParser, type ParsedMail } from "mailparser";

import * as email from "@/lib/inbox/email";
import { CONTENT_MAX_CHARS } from "@/lib/limits";

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 缺文件时靠已有环境变量 */
  }
}

const LOCK_FILE = join(tmpdir(), "loom-inbox-mail.lock");
const MAX_FAILURES = 3;

interface MailConfig {
  host: string;
  port: number;
  secure: boolean;
  user: string;
  pass: string;
  mailbox: string;
  folder?: string;
  ownerEmail: string;
  pollMs: number;
}

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`缺少环境变量 ${name}`);
  return value;
}

function readConfig(): MailConfig {
  const portRaw = Number(process.env.LOOM_INBOX_IMAP_PORT ?? 993);
  const pollRaw = Number(process.env.LOOM_INBOX_POLL_MS ?? 180_000);
  return {
    host: required("LOOM_INBOX_IMAP_HOST"),
    port: Number.isFinite(portRaw) && portRaw > 0 ? portRaw : 993,
    secure: (process.env.LOOM_INBOX_IMAP_SECURE ?? "1") !== "0",
    user: required("LOOM_INBOX_IMAP_USER"),
    pass: required("LOOM_INBOX_IMAP_PASS"),
    mailbox: process.env.LOOM_INBOX_MAILBOX?.trim() || "INBOX",
    folder: process.env.LOOM_INBOX_FOLDER?.trim() || undefined,
    ownerEmail: required("LOOM_INBOX_OWNER_EMAIL"),
    // 轮询下限 15s：再快没有意义，只会给邮箱服务器添压力。
    pollMs: Number.isFinite(pollRaw) ? Math.max(15_000, pollRaw) : 180_000,
  };
}

/** 单实例锁：同机多副本时避免重复轮询（跨机部署请只在一台启用 cron）。 */
function acquireLock(): (() => void) | null {
  try {
    const pid = Number(readFileSync(LOCK_FILE, "utf8").trim());
    if (pid && pid !== process.pid && isAlive(pid)) return null;
  } catch {
    /* 没有锁文件：正常 */
  }
  writeFileSync(LOCK_FILE, String(process.pid));
  return () => {
    try {
      unlinkSync(LOCK_FILE);
    } catch {
      /* 清理失败不影响退出 */
    }
  };
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connect(config: MailConfig): Promise<ImapFlow> {
  const client = new ImapFlow({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: { user: config.user, pass: config.pass },
    logger: false,
  });
  await client.connect();
  if (config.folder) {
    try {
      await client.mailboxCreate(config.folder);
    } catch {
      /* 已存在 */
    }
  }
  console.error(
    `[loom][inbox-mail] 已连接 ${config.host}:${config.port}，轮询 ${config.mailbox}（每 ${Math.round(
      config.pollMs / 1000,
    )}s）`,
  );
  return client;
}

async function markProcessed(client: ImapFlow, config: MailConfig, uid: number): Promise<void> {
  if (config.folder) {
    try {
      await client.messageMove(String(uid), config.folder, { uid: true });
      return;
    } catch (e) {
      console.error(
        `[loom][inbox-mail] 移动到 ${config.folder} 失败，改标记已读：${(e as Error).message}`,
      );
    }
  }
  await client.messageFlagsAdd(String(uid), ["\\Seen"], { uid: true });
}

function headerValue(parsed: ParsedMail, name: string): string | undefined {
  const value = parsed.headers.get(name);
  return typeof value === "string" ? value : undefined;
}

async function handleFailure(
  client: ImapFlow,
  config: MailConfig,
  uid: number,
  failures: Map<number, number>,
  reason: string,
): Promise<void> {
  const count = (failures.get(uid) ?? 0) + 1;
  failures.set(uid, count);
  console.error(`[loom][inbox-mail] uid=${uid} 入库失败（第 ${count} 次）：${reason}`);
  if (count < MAX_FAILURES) return;

  // 保留未读会永远重试；到上限后跳过并留日志，人工再处理。
  failures.delete(uid);
  try {
    await markProcessed(client, config, uid);
  } catch {
    /* 标记失败下轮还会再试 */
  }
  console.error(`[loom][inbox-mail] uid=${uid} 连续失败 ${MAX_FAILURES} 次，已跳过`);
}

async function processOne(
  client: ImapFlow,
  config: MailConfig,
  ownerId: string,
  uid: number,
  failures: Map<number, number>,
  ingestInboxContent: typeof import("@/lib/inbox/ingest").ingestInboxContent,
  IngestError: typeof import("@/lib/inbox/ingest").IngestError,
): Promise<void> {
  const fetched = await client.fetchOne(String(uid), { source: true, uid: true }, { uid: true });
  if (!fetched || !fetched.source) {
    failures.delete(uid);
    return;
  }

  let parsed: ParsedMail;
  try {
    parsed = await simpleParser(fetched.source);
  } catch (e) {
    await handleFailure(client, config, uid, failures, `解析失败：${(e as Error).message}`);
    return;
  }

  if (
    email.isAutoSubmitted({
      autoSubmitted: headerValue(parsed, "auto-submitted"),
      autoResponseSuppress: headerValue(parsed, "x-auto-response-suppress"),
      precedence: headerValue(parsed, "precedence"),
    })
  ) {
    console.error(`[loom][inbox-mail] 跳过自动回复（uid=${uid}）`);
    await markProcessed(client, config, uid);
    return;
  }

  const body = email.emailBodyToMarkdown({
    text: parsed.text,
    html: typeof parsed.html === "string" ? parsed.html : undefined,
  });
  if (!body.trim()) {
    console.error(`[loom][inbox-mail] 正文为空，跳过（uid=${uid}）`);
    await markProcessed(client, config, uid);
    return;
  }

  if (parsed.attachments.length > 0) {
    console.error(
      `[loom][inbox-mail] 有 ${parsed.attachments.length} 个附件已忽略（uid=${uid}）`,
    );
  }

  const header = email.emailContentHeader(parsed.from?.text, parsed.date);
  const truncated = email.truncateEmailBody(body, Math.max(0, CONTENT_MAX_CHARS - header.length - 2));
  const content = `${header}\n\n${truncated.content}`;

  try {
    const result = await ingestInboxContent(ownerId, {
      content,
      title: email.emailTitle(parsed.subject, body),
      sourceType: "email",
      channel: "email",
      externalId: email.emailExternalId(parsed.messageId, {
        from: parsed.from?.text,
        date: parsed.date,
        subject: parsed.subject,
      }),
      fetchedAt: parsed.date?.getTime() ?? Date.now(),
    });
    failures.delete(uid);
    console.error(
      `[loom][inbox-mail] 已入库 uid=${uid} doc=${result.docId}${result.duplicated ? "（重复）" : ""}${
        truncated.truncated ? "（正文已截断）" : ""
      }`,
    );
    await markProcessed(client, config, uid);
  } catch (e) {
    await handleFailure(
      client,
      config,
      uid,
      failures,
      e instanceof IngestError ? e.message : (e as Error).message,
    );
  }
}

async function processUnseen(
  client: ImapFlow,
  config: MailConfig,
  ownerId: string,
  failures: Map<number, number>,
  ingestInboxContent: typeof import("@/lib/inbox/ingest").ingestInboxContent,
  IngestError: typeof import("@/lib/inbox/ingest").IngestError,
): Promise<void> {
  const lock = await client.getMailboxLock(config.mailbox);
  try {
    const uids = await client.search({ seen: false }, { uid: true });
    if (!uids) return;
    for (const uid of uids) {
      if (!client.usable) break;
      await processOne(client, config, ownerId, uid, failures, ingestInboxContent, IngestError);
    }
  } finally {
    lock.release();
  }
}

async function main(): Promise<void> {
  const config = readConfig();
  const release = acquireLock();
  if (!release) {
    console.error(`[loom][inbox-mail] 已有实例在运行（锁文件 ${LOCK_FILE}），退出。`);
    process.exit(1);
  }

  // env 加载先于应用模块 import（lib/db 模块求值时读 DATABASE_URL）。
  const { prisma } = await import("@/lib/db");
  const { ingestInboxContent, IngestError } = await import("@/lib/inbox/ingest");

  const user = await prisma.user.findUnique({
    where: { email: config.ownerEmail },
    select: { id: true },
  });
  if (!user) {
    console.error(`[loom][inbox-mail] LOOM_INBOX_OWNER_EMAIL=${config.ownerEmail} 查无此人，拒绝启动。`);
    release();
    process.exit(1);
  }

  let stopping = false;
  const shutdown = () => {
    stopping = true;
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  const failures = new Map<number, number>();
  let client: ImapFlow | null = null;

  try {
    while (!stopping) {
      try {
        client ??= await connect(config);
        await processUnseen(client, config, user.id, failures, ingestInboxContent, IngestError);
      } catch (e) {
        console.error(`[loom][inbox-mail] 轮询失败：${(e as Error).message}`);
        if (client) {
          await client.logout().catch(() => undefined);
          client = null;
        }
        await sleep(Math.min(config.pollMs, 30_000));
        continue;
      }
      if (!stopping) await sleep(config.pollMs);
    }
  } finally {
    if (client) await client.logout().catch(() => undefined);
    release();
    await prisma.$disconnect();
  }
  console.error("[loom][inbox-mail] 已停止。");
}

void main().catch((e) => {
  console.error("[loom][inbox-mail] 启动失败：", e);
  process.exitCode = 1;
});
