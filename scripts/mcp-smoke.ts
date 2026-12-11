/**
 * MCP 服务端端到端冒烟（docs/05-对话与Agent/MCP服务端方案.md §六 M1/M2 验收）。
 *
 *   pnpm mcp:smoke        （需 loom-db 在跑；不需要 Web 服务）
 *
 * spawn 真实进程走 JSON-RPC over stdio：握手 → tools/list → 三件套实测 →
 * 草稿/无权拒绝 → stdout 纯净守卫。身份缺失的拒绝启动也在这里验。
 * 与 agent-smoke 同定位：验收脚本，不进 verify（要真实库与子进程）。
 */

import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import process from "node:process";
import readline from "node:readline";

for (const file of [".env", ".env.local"]) {
  try {
    process.loadEnvFile(file);
  } catch {
    /* 缺文件时靠已有环境变量 */
  }
}

let failed = 0;
function check(name: string, ok: boolean, detail?: string): void {
  console.log(`${ok ? "✓" : "✗"} ${name}${ok ? "" : `　→　${detail ?? ""}`}`);
  if (!ok) failed++;
}

interface RpcResponse {
  id: number;
  result?: Record<string, unknown>;
  error?: { message: string };
}

/** 拉起服务进程，按行收 stdout（每行必须是一个完整 JSON-RPC 消息）。 */
function startServer(env: Record<string, string>): {
  child: ChildProcessWithoutNullStreams;
  request: (method: string, params?: unknown) => Promise<RpcResponse>;
  notify: (method: string, params?: unknown) => void;
  stdoutLines: string[];
  stderrText: () => string;
} {
  // 直接用 node 跑 tsx CLI（不走 shell）：Windows 下 shell:true 会让 kill 只杀
  // cmd 壳而留下孤儿 node 进程。
  const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "scripts/mcp-server.ts"], {
    env: { ...process.env, ...env },
    cwd: process.cwd(),
  });
  const stdoutLines: string[] = [];
  let stderr = "";
  const pending = new Map<number, (r: RpcResponse) => void>();
  let nextId = 1;

  readline.createInterface({ input: child.stdout }).on("line", (line) => {
    stdoutLines.push(line);
    try {
      const msg = JSON.parse(line) as RpcResponse;
      if (msg.id != null && pending.has(msg.id)) {
        pending.get(msg.id)!(msg);
        pending.delete(msg.id);
      }
    } catch {
      /* 非 JSON 行由 stdout 纯净守卫断言 */
    }
  });
  child.stderr.on("data", (d) => {
    stderr += String(d);
  });

  return {
    child,
    stdoutLines,
    stderrText: () => stderr,
    notify: (method, params) => {
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
    },
    request: (method, params) =>
      new Promise<RpcResponse>((resolve, reject) => {
        const id = nextId++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`${method} 超时（15s）`));
        }, 15_000);
        pending.set(id, (r) => {
          clearTimeout(timer);
          resolve(r);
        });
        child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      }),
  };
}

async function main(): Promise<void> {
  const { prisma } = await import("../src/lib/db");

  // ---- 0. 身份缺失 → 拒绝启动 ----
  const noUser = startServer({ LOOM_MCP_USER: "" });
  const exitCode = await new Promise<number | null>((resolve) => {
    noUser.child.on("exit", resolve);
    setTimeout(() => resolve(null), 15_000);
  });
  check("LOOM_MCP_USER 缺失 → 进程退出码 1", exitCode === 1, `实际 ${exitCode}`);
  check("拒绝原因在 stderr", noUser.stderrText().includes("LOOM_MCP_USER"));
  noUser.child.kill();

  // ---- 找身份与样本 ----
  const user = await prisma.user.findFirst({
    where: { documents: { some: { inbox: false } } },
    select: { id: true, email: true },
  });
  if (!user) {
    console.log("库里没有任何带正式文档的用户，先造一篇文档再跑冒烟。");
    process.exit(1);
  }
  const doc = await prisma.document.findFirst({
    where: { ownerId: user.id, inbox: false },
    orderBy: { updatedAt: "desc" },
    select: { id: true, title: true, content: true },
  });
  const draft = await prisma.document.findFirst({
    where: { ownerId: user.id, inbox: true },
    select: { id: true },
  });
  // 草稿反链样本：有一篇草稿链到了样本文档时，验证反链不出现它。
  const draftBacklink = await prisma.documentLink.findFirst({
    where: { targetId: doc?.id ?? "", source: { inbox: true } },
    select: { source: { select: { id: true } } },
  });
  const topicDoc = await prisma.document.findFirst({
    where: { ownerId: user.id, inbox: false, docKind: "synthesis" },
    orderBy: { updatedAt: "desc" },
    select: { id: true, title: true },
  });

  const srv = startServer({ LOOM_MCP_USER: user.email });
  try {
    // ---- 1. 握手与工具清单 ----
    const init = await srv.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mcp-smoke", version: "0.0.0" },
    });
    check("initialize 握手成功", Boolean(init.result), JSON.stringify(init.error ?? {}));
    check("initialize 返回服务端 instructions", typeof init.result?.instructions === "string");
    srv.notify("notifications/initialized");

    const list = await srv.request("tools/list");
    const tools = (list.result?.tools ?? []) as Array<{
      name: string;
      inputSchema: { type: string };
      outputSchema?: { type: string };
      annotations?: { readOnlyHint?: boolean };
    }>;
    check(
      "tools/list 返回 P1 七个读工具且 input/output schema 都是 object",
      JSON.stringify(tools.map((t) => t.name).sort()) ===
        JSON.stringify([
          "get_context",
          "get_related",
          "get_topic",
          "list_docs",
          "list_topics",
          "read_doc",
          "search_docs",
        ]) &&
        tools.every((t) => t.inputSchema.type === "object") &&
        tools.every((t) => t.outputSchema?.type === "object"),
    );
    check(
      "只读工具带 readOnlyHint 注解",
      tools.every((t) => t.annotations?.readOnlyHint === true),
    );

    const call = async (name: string, args: unknown) => {
      const r = await srv.request("tools/call", { name, arguments: args });
      const content = (r.result?.content ?? []) as Array<{ type: string; text: string }>;
      return {
        isError: Boolean(r.result?.isError),
        text: content.map((c) => c.text).join(""),
        rpcError: r.error,
      };
    };

    // ---- 2. list_topics ----
    const topics = await call("list_topics", {});
    const topicsJson = JSON.parse(topics.text) as {
      offset: number;
      limit: number;
      hasMore: boolean;
      topics: unknown[];
    };
    check("list_topics 成功且出参是 JSON", !topics.isError && topics.text.startsWith("{"));
    check(
      "list_topics 带 offset/limit/hasMore 分页字段",
      topicsJson.offset === 0 && topicsJson.limit === 50 && typeof topicsJson.hasMore === "boolean",
    );

    // ---- 3. search_docs ----
    const query = doc!.title.slice(0, 8);
    const search = await call("search_docs", { query, limit: 5 });
    const searchJson = JSON.parse(search.text) as { mode: string; results: Array<{ docId: string }> };
    check("search_docs 成功（hybrid 或 lexical 降级都算通）", !search.isError && ["hybrid", "lexical"].includes(searchJson.mode));
    check("search_docs 命中样本文档", searchJson.results.some((r) => r.docId === doc!.id), `query=${query}`);

    const paged = await call("search_docs", { query, offset: 100, limit: 5 });
    const pagedJson = JSON.parse(paged.text) as { results: unknown[]; total: number };
    check("search_docs offset 翻页（越界返回空）", !paged.isError && pagedJson.results.length === 0 && pagedJson.total >= 1);

    const topicSearch = await call("search_docs", { query, scope: "topic", limit: 5 });
    const topicJson = JSON.parse(topicSearch.text) as { results: Array<{ docKind: string }> };
    check(
      "search_docs scope=topic 只返回编译知识",
      !topicSearch.isError && topicJson.results.every((r) => ["index", "synthesis"].includes(r.docKind)),
      topicSearch.text.slice(0, 200) + JSON.stringify(topicSearch.rpcError ?? {}),
    );

    const future = await call("search_docs", { query, updatedAfter: "2999-01-01" });
    check(
      "search_docs updatedAfter 未来日期 → 空结果",
      !future.isError && JSON.parse(future.text).results.length === 0,
      future.text.slice(0, 200) + JSON.stringify(future.rpcError ?? {}),
    );

    // ---- 4. read_doc：outline / summary / full / 续读 / 拒绝路径 ----
    const outline = await call("read_doc", { docId: doc!.id });
    const outlineJson = JSON.parse(outline.text) as { mode: string; outline: string; tags?: string[] };
    check("read_doc 默认 outline", !outline.isError && outlineJson.mode === "outline" && typeof outlineJson.outline === "string");
    check("read_doc 出参带 tags（人工标签）", Array.isArray(outlineJson.tags));

    const summary = await call("read_doc", { docId: doc!.id, mode: "summary" });
    const summaryJson = JSON.parse(summary.text) as { summary: string | null; outline: string };
    check(
      "read_doc summary 返回摘要 + 标题结构",
      !summary.isError && "summary" in summaryJson && typeof summaryJson.outline === "string",
    );

    const full = await call("read_doc", { docId: doc!.id, mode: "full" });
    const fullJson = JSON.parse(full.text) as {
      content: string;
      truncated?: boolean;
      remaining?: number;
      backlinks: Array<{ docId: string }>;
    };
    check("read_doc full 拿到正文", !full.isError && fullJson.content.length > 0);
    check("full 正文不超 20k", fullJson.content.length <= 20_000);
    check("full 出参带反链字段", Array.isArray(fullJson.backlinks));
    check("full 正文不含 base64 图", !fullJson.content.includes("data:image"));
    if (draftBacklink) {
      check(
        "反链不出现草稿（草稿不出站）",
        !fullJson.backlinks.some((b) => b.docId === draftBacklink.source.id),
      );
    } else {
      console.log("- 没有草稿链到样本文档，跳过反链草稿实测（静态回归已锁 inbox 过滤）");
    }

    const continued = await call("read_doc", {
      docId: doc!.id,
      mode: "full",
      offset: fullJson.content.length,
    });
    const continuedJson = JSON.parse(continued.text) as { content: string; truncated?: boolean };
    check(
      "offset 可续读（越界返回空正文）",
      !continued.isError && continuedJson.content.length === 0 && !continuedJson.truncated,
    );

    const ghost = await call("read_doc", { docId: "no-such-doc-id" });
    check("不存在的 docId → isError（not_found 口径）", ghost.isError);
    if (draft) {
      const draftRead = await call("read_doc", { docId: draft.id });
      check("inbox 草稿不出站（owner 本人也拒绝）", draftRead.isError);
    } else {
      console.log("- 库里没有草稿，跳过 inbox 拒绝实测（静态回归已锁源码判断）");
    }

    const badArgs = await call("search_docs", {});
    check("缺 query → 参数错误挡回", badArgs.isError || Boolean(badArgs.rpcError));

    // ---- 5. P1 读工具：get_context / get_topic / get_related / list_docs ----
    const ctx = await call("get_context", { query, maxChars: 2000 });
    const ctxJson = JSON.parse(ctx.text) as {
      text: string;
      citations: unknown[];
      mode: string;
      chars: number;
    };
    check(
      "get_context 返回上下文包与 citations",
      !ctx.isError && typeof ctxJson.text === "string" &&
        Array.isArray(ctxJson.citations) && ["hybrid", "lexical"].includes(ctxJson.mode),
      ctx.text.slice(0, 200),
    );
    check("get_context 不超字符预算", ctxJson.chars <= 2000);

    if (topicDoc) {
      const topic = await call("get_topic", { docId: topicDoc.id });
      const topicJson = JSON.parse(topic.text) as {
        docId: string;
        sourceDocs: unknown[];
        relatedTopics: unknown[];
        status: string;
      };
      check(
        "get_topic 返回主题派生信息",
        !topic.isError && topicJson.docId === topicDoc.id &&
          Array.isArray(topicJson.sourceDocs) && Array.isArray(topicJson.relatedTopics),
        topic.text.slice(0, 200),
      );
      const topicByTitle = await call("get_topic", { title: topicDoc.title });
      check("get_topic 支持标题入口", !topicByTitle.isError, topicByTitle.text.slice(0, 200));
    } else {
      console.log("- 库里没有编译主题页，跳过 get_topic 实测");
    }

    const rel = await call("get_related", { docId: doc!.id, limit: 3 });
    check("get_related 返回相关文档数组", !rel.isError && Array.isArray(JSON.parse(rel.text).related));

    const listed = await call("list_docs", { limit: 5 });
    const listedJson = JSON.parse(listed.text) as { docs: unknown[] };
    check("list_docs 返回文档清单（≤5 条）", !listed.isError && Array.isArray(listedJson.docs) && listedJson.docs.length <= 5);

    // ---- 5. stdout 纯净 ----
    const dirty = srv.stdoutLines.filter((l) => {
      try {
        JSON.parse(l);
        return false;
      } catch {
        return true;
      }
    });
    check("stdout 每一行都是合法 JSON（协议信道无杂音）", dirty.length === 0, dirty.slice(0, 3).join(" | "));
  } finally {
    srv.child.kill();
  }

  // ---- 6. 写工具（LOOM_MCP_WRITE=1）：只进 Inbox + sourceUrl 幂等 ----
  const writeSrv = startServer({ LOOM_MCP_USER: user.email, LOOM_MCP_WRITE: "1" });
  let createdDocId: string | undefined;
  try {
    await writeSrv.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mcp-smoke-write", version: "0.0.0" },
    });
    writeSrv.notify("notifications/initialized");
    const writeList = await writeSrv.request("tools/list");
    const writeTools = (writeList.result?.tools ?? []) as Array<{ name: string }>;
    check(
      "LOOM_MCP_WRITE=1 才暴露 save_to_inbox",
      writeTools.some((tool) => tool.name === "save_to_inbox"),
    );

    const callWrite = async (args: Record<string, unknown>) => {
      const r = await writeSrv.request("tools/call", { name: "save_to_inbox", arguments: args });
      const content = (r.result?.content ?? []) as Array<{ text: string }>;
      return { isError: Boolean(r.result?.isError), text: content.map((c) => c.text).join("") };
    };

    const sourceUrl = `https://example.com/mcp-smoke-${Date.now()}`;
    const first = await callWrite({
      title: "MCP 冒烟草稿",
      content: "# 冒烟\n\n这是一条只用于验证写链路的草稿。",
      sourceUrl,
    });
    const firstJson = JSON.parse(first.text) as { docId: string; duplicated: boolean };
    createdDocId = firstJson.docId;
    check("save_to_inbox 新建草稿", !first.isError && firstJson.duplicated === false, first.text);

    const row = await prisma.document.findUnique({
      where: { id: firstJson.docId },
      select: { inbox: true, sourceType: true, externalId: true },
    });
    check(
      "写工具只进 Inbox，并落 mcp 出处",
      row?.inbox === true && row.sourceType === "mcp" && Boolean(row.externalId),
    );

    const second = await callWrite({ content: "同一来源的不同正文", sourceUrl });
    const secondJson = JSON.parse(second.text) as { docId: string; duplicated: boolean };
    check(
      "同一 sourceUrl 幂等（duplicated=true，不新建第二份）",
      !second.isError && secondJson.duplicated === true && secondJson.docId === firstJson.docId,
    );
  } finally {
    writeSrv.child.kill();
    // 冒烟不留脏数据：删掉这次写入的草稿（版本/链接随文档级联删除）。
    if (createdDocId) {
      await prisma.document.delete({ where: { id: createdDocId } }).catch(() => undefined);
    }
  }

  console.log(failed === 0 ? "\nMCP 冒烟全部通过。" : `\n${failed} 条失败。`);
  process.exit(failed === 0 ? 0 : 1);
}

void main().catch((e) => {
  console.error("冒烟脚本自身出错：", e);
  process.exit(1);
});