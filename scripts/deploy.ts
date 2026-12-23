/**
 * 本机一键部署 / 回滚（部署规范化 §4.8 的本地兜底入口，不依赖 GitHub Actions）。
 *
 *   pnpm deploy:local status              # 查看 current、releases、服务与健康状态
 *   pnpm deploy:local deploy [ref]        # 发布指定 commit（默认当前 HEAD，只包含已提交内容）
 *   pnpm deploy:local rollback [id]       # 回滚（默认上一版本；可指定 release-id 切回）
 *   pnpm deploy:local logs                # 查看最近发布记录
 *
 * 默认走受限部署账号 `loom-deploy` + 本机 `~/.ssh/loom_deploy`；可用环境变量覆盖：
 *   LOOM_DEPLOY_HOST / LOOM_DEPLOY_USER / LOOM_DEPLOY_KEY / LOOM_DEPLOY_PUBLIC_URL
 *
 * 流程与 GitHub Actions 完全一致：`git archive` → scp tar → 服务器 `loom-deploy release`
 * （服务器侧仍是受限构建约 20+ 分钟，脚本用 setsid 脱离会话并轮询日志）。
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

const HOST = process.env.LOOM_DEPLOY_HOST || "39.106.61.71";
const USER = process.env.LOOM_DEPLOY_USER || "loom-deploy";
const KEY = process.env.LOOM_DEPLOY_KEY || path.join(os.homedir(), ".ssh", "loom_deploy");
const PUBLIC_URL =
  process.env.LOOM_DEPLOY_PUBLIC_URL || process.env.LOOM_PUBLIC_URL || `http://${HOST}`;
const DEPLOY_BIN = "/opt/loom/shared/bin/loom-deploy";
const TARGET = `${USER}@${HOST}`;
const SSH_OPTS = [
  "-i",
  KEY,
  "-o",
  "BatchMode=yes",
  "-o",
  "ConnectTimeout=20",
  "-o",
  "StrictHostKeyChecking=accept-new",
];

function fail(message: string): never {
  console.error(`[deploy:local][error] ${message}`);
  process.exit(1);
}

function ensureKey(): void {
  if (!existsSync(KEY)) {
    fail(
      `找不到部署私钥 ${KEY}。请确认已配置，或用 LOOM_DEPLOY_KEY / LOOM_DEPLOY_USER / LOOM_DEPLOY_HOST 指定。`,
    );
  }
}

function sshCapture(script: string): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync("ssh", [...SSH_OPTS, TARGET, script], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  if (res.error) fail(`无法执行 ssh：${res.error.message}`);
  return { status: res.status, stdout: res.stdout ?? "", stderr: res.stderr ?? "" };
}

function sshInherit(script: string): number {
  const res = spawnSync("ssh", [...SSH_OPTS, TARGET, script], { stdio: "inherit" });
  if (res.error) fail(`无法执行 ssh：${res.error.message}`);
  return res.status ?? 1;
}

function printTailHint(stderr: string): void {
  if (/UNPROTECTED PRIVATE KEY|too open/i.test(stderr)) {
    console.error(
      "提示：Windows 下请收紧私钥权限，例如 PowerShell：icacls \"$env:USERPROFILE\\.ssh\\loom_deploy\" /inheritance:r /grant:r \"$env:USERNAME:R\"",
    );
  }
}

function commandStatus(): void {
  ensureKey();
  const code = sshInherit(`${DEPLOY_BIN} status`);
  if (code !== 0) process.exit(code);
}

function commandLogs(): void {
  ensureKey();
  const res = sshCapture(`tail -n 20 /opt/loom/shared/deploy-log.ndjson 2>/dev/null || echo '(暂无发布记录)'`);
  if (res.status !== 0) {
    printTailHint(res.stderr);
    fail(`读取发布记录失败：${res.stderr.trim()}`);
  }
  process.stdout.write(res.stdout);
}

function commandRollback(args: string[]): void {
  ensureKey();
  const release = args[0] ?? "";
  if (release && !/^[A-Za-z0-9._-]+$/.test(release)) {
    fail("release-id 只允许字母/数字/点/下划线/短横线");
  }
  const cmd = release ? `${DEPLOY_BIN} rollback ${release}` : `${DEPLOY_BIN} rollback`;
  const code = sshInherit(`LOOM_DEPLOY_SOURCE=manual ${cmd}`);
  if (code !== 0) process.exit(code);
}

async function commandDeploy(args: string[]): Promise<void> {
  ensureKey();
  const ref = args[0] || "HEAD";

  const rev = spawnSync("git", ["rev-parse", `${ref}^{commit}`], { encoding: "utf8" });
  if (rev.status !== 0) fail(`无法解析 commit：${ref}（${(rev.stderr || "").trim()}）`);
  const sha = (rev.stdout || "").trim();
  if (!/^[0-9a-f]{40}$/.test(sha)) fail(`解析出的 commit 非法：${sha}`);

  const oneline = spawnSync("git", ["log", "-1", "--oneline", sha], { encoding: "utf8" });
  console.log(`[deploy:local] 目标 commit：${(oneline.stdout || sha).trim()} (${ref})`);

  const dirty = spawnSync("git", ["status", "--porcelain"], { encoding: "utf8" });
  if ((dirty.stdout || "").trim()) {
    console.warn("[deploy:local][warn] 工作区有未提交改动：本次只发布已提交的 commit，未包含这些改动");
  }
  const ahead = spawnSync("git", ["log", "--oneline", `origin/main..${sha}`], { encoding: "utf8" });
  const unpushed = (ahead.stdout || "").trim().split("\n").filter(Boolean).length;
  if (unpushed > 0) {
    console.warn(`[deploy:local][warn] 该 commit 有 ${unpushed} 个本地提交尚未 push 到 origin/main（仅提示，不影响发布）`);
  }

  const tmpDir = mkdtempSync(path.join(os.tmpdir(), "loom-deploy-"));
  const tarPath = path.join(tmpDir, `loom-${sha}.tar`);
  const tarPathPosix = tarPath.replace(/\\/g, "/");
  const tarRemote = `/tmp/loom-${sha}.tar`;
  const remoteLog = `/tmp/loom-deploy-${sha}.log`;
  const remoteRc = `/tmp/loom-deploy-${sha}.rc`;

  try {
    console.log("[deploy:local] 打包源码（git archive）…");
    const archive = spawnSync("git", ["archive", "--format=tar", sha, "-o", tarPath], { stdio: "inherit" });
    if (archive.status !== 0) fail("git archive 失败");

    console.log(`[deploy:local] 上传源码包到 ${TARGET}…`);
    const scp = spawnSync(
      "scp",
      ["-i", KEY, "-o", "BatchMode=yes", "-o", "ConnectTimeout=20", tarPathPosix, `${TARGET}:${tarRemote}`],
      { stdio: "inherit" },
    );
    if (scp.error) fail(`无法执行 scp：${scp.error.message}`);
    if (scp.status !== 0) fail("上传源码包失败（检查网络与部署密钥）");

    console.log("[deploy:local] 启动服务器端发布（构建约需 20+ 分钟，已脱离 SSH 会话后台执行）…");
    const launch = sshCapture(
      `rm -f ${remoteRc} ${remoteLog}; setsid sh -c 'LOOM_DEPLOY_SOURCE=manual LOOM_PUBLIC_URL="${PUBLIC_URL}" ${DEPLOY_BIN} release ${sha} --tar ${tarRemote} --source manual > ${remoteLog} 2>&1; echo $? > ${remoteRc}' >/dev/null 2>&1 </dev/null & echo started`,
    );
    if (launch.status !== 0) {
      printTailHint(launch.stderr);
      fail(`启动远端发布失败：${launch.stderr.trim() || launch.stdout.trim()}`);
    }

    let printedLines = 0;
    let rc: number | null = null;
    const startedAt = Date.now();
    const maxMs = 60 * 60 * 1000;
    while (true) {
      if (Date.now() - startedAt > maxMs) {
        fail(`等待发布结果超时（1 小时）；请登录服务器查看 journal/systemd 与 ${remoteLog}`);
      }
      const poll = sshCapture(
        `cat ${remoteLog} 2>/dev/null || true; echo '---RC---'; if [ -f ${remoteRc} ]; then cat ${remoteRc}; else echo running; fi`,
      );
      if (poll.status !== 0) {
        // 网络抖动：继续重试，不直接判失败
        await sleep(10_000);
        continue;
      }
      const marker = poll.stdout.lastIndexOf("---RC---");
      const logText = marker >= 0 ? poll.stdout.slice(0, marker) : poll.stdout;
      const rcText = marker >= 0 ? poll.stdout.slice(marker + "---RC---".length).trim() : "running";

      const lines = logText.split(/\r?\n/);
      if (lines.length > printedLines) {
        const fresh = lines.slice(printedLines).join("\n").trimEnd();
        if (fresh) process.stdout.write(`${fresh}\n`);
        printedLines = lines.length;
      }

      if (/^\d+$/.test(rcText)) {
        rc = Number(rcText);
        break;
      }
      await sleep(10_000);
    }

    sshCapture(`rm -f ${remoteLog} ${remoteRc} ${tarRemote}`);
    if (rc !== 0) {
      console.error(`[deploy:local][error] 发布失败（退出码 ${rc}）；若已切换会自动回滚，日志见服务器 /opt/loom/shared/logs/`);
      process.exit(rc ?? 1);
    }

    console.log("[deploy:local] 发布成功，核对公网健康状态：");
    const health = sshCapture(`curl -fsS --max-time 5 ${PUBLIC_URL}/api/health 2>/dev/null || echo '(公网健康检查不可达)'`);
    process.stdout.write(`${health.stdout.trim()}\n`);
    console.log("[deploy:local] 完成。查看状态：pnpm deploy:local status");
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function main(): Promise<void> {
  const [cmd, ...rest] = process.argv.slice(2);
  switch (cmd) {
    case "deploy":
      await commandDeploy(rest);
      break;
    case "rollback":
      commandRollback(rest);
      break;
    case "status":
      commandStatus();
      break;
    case "logs":
      commandLogs();
      break;
    default:
      console.log(
        [
          "用法：pnpm deploy:local <命令>",
          "  status              查看线上 current / releases / 服务 / health",
          "  deploy [ref]        发布指定 commit（默认当前 HEAD，只含已提交内容）",
          "  rollback [id]       回滚（默认上一版本；可指定 release-id）",
          "  logs                查看最近发布记录",
        ].join("\n"),
      );
      process.exit(cmd ? 2 : 0);
  }
}

void main();
