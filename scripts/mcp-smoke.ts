/**
 * MCP 服务端端到端冒烟（docs/MCP服务端方案.md §六 M1/M2 验收）。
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

  const srv = startServer({ LOOM_MCP_USER: user.email });
  try {
    // ---- 1. 握手与工具清单 ----
    const init = await srv.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mcp-smoke", version: "0.0.0" },
    });
    check("initialize 握手成功", Boolean(init.result), JSON.stringify(init.error ?? {}));
    srv.notify("notifications/initialized");

    const list = await srv.request("tools/list");
    const tools = (list.result?.tools ?? []) as Array<{ name: string; inputSchema: { type: string } }>;
    check(
      "tools/list 返回三件套且 schema 是 object",
      JSON.stringify(tools.map((t) => t.name).sort()) ===
        JSON.stringify(["list_topics", "read_doc", "search_docs"]) &&
        tools.every((t) => t.inputSchema.type === "object"),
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
    check("list_topics 成功且出参是 JSON", !topics.isError && topics.text.startsWith("{"));

    // ---- 3. search_docs ----
    const query = doc!.title.slice(0, 8);
    const search = await call("search_docs", { query, limit: 5 });
    const searchJson = JSON.parse(search.text) as { mode: string; results: Array<{ docId: string }> };
    check("search_docs 成功（hybrid 或 lexical 降级都算通）", !search.isError && ["hybrid", "lexical"].includes(searchJson.mode));
    check("search_docs 命中样本文档", searchJson.results.some((r) => r.docId === doc!.id), `query=${query}`);

    // ---- 4. read_doc：outline / full / 拒绝路径 ----
    const outline = await call("read_doc", { docId: doc!.id });
    const outlineJson = JSON.parse(outline.text) as { mode: string; outline: string };
    check("read_doc 默认 outline", !outline.isError && outlineJson.mode === "outline" && typeof outlineJson.outline === "string");

    const full = await call("read_doc", { docId: doc!.id, mode: "full" });
    const fullJson = JSON.parse(full.text) as { content: string; truncated?: boolean; backlinks: unknown[] };
    check("read_doc full 拿到正文", !full.isError && fullJson.content.length > 0);
    check("full 正文不超 20k", fullJson.content.length <= 20_000);
    check("full 出参带反链字段", Array.isArray(fullJson.backlinks));
    check("full 正文不含 base64 图", !fullJson.content.includes("data:image"));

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

  console.log(failed === 0 ? "\nMCP 冒烟全部通过。" : `\n${failed} 条失败。`);
  process.exit(failed === 0 ? 0 : 1);
}

void main().catch((e) => {
  console.error("冒烟脚本自身出错：", e);
  process.exit(1);
});