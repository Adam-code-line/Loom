/**
 * 对外 origin 推导守卫（src/lib/request-origin.ts）。
 *
 * 事故背景：`next start -H 127.0.0.1 -p 3000` 时 Next 不看 Host 头，用绑定地址
 * （http://localhost:3000）补全 middleware 与 RSC redirect() 的相对路径，
 * nginx 反代后浏览器被送去 localhost:3000/login。
 *
 * 覆盖：
 *   1. originFromHeaders：转发头优先 / Host 回退 / 多值取首个 / 非法值回退 / 协议判定；
 *   2. 静态接线：middleware 走 originFromHeaders，页面不再写相对路径 redirect("/...")。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { check } from "./_harness";
import { originFromHeaders } from "../src/lib/request-origin";

const from = (headers: Record<string, string>) => (name: string) => headers[name] ?? null;
const FALLBACK = "http://localhost:3000";

check(
  "nginx 场景：Host + X-Forwarded-Proto 推导出公网 origin",
  originFromHeaders(from({ host: "39.106.61.71", "x-forwarded-proto": "http" }), FALLBACK) ===
    "http://39.106.61.71",
);
check(
  "X-Forwarded-Host 优先于 Host（多级代理逗号列表取第一个）",
  originFromHeaders(
    from({
      "x-forwarded-host": "loom.example.com, inner",
      host: "127.0.0.1:3000",
      "x-forwarded-proto": "https",
    }),
    FALLBACK,
  ) === "https://loom.example.com",
);
check(
  "本地直连无转发头：Host 带端口原样保留",
  originFromHeaders(from({ host: "localhost:3000" }), FALLBACK) === "http://localhost:3000",
);
check(
  "Host 缺失或非法时回退 fallback",
  originFromHeaders(from({}), FALLBACK) === FALLBACK &&
    originFromHeaders(from({ host: "bad host/" }), FALLBACK) === FALLBACK,
);
check(
  "x-forwarded-proto 非法值不采信，协议按 fallback 判定",
  originFromHeaders(from({ host: "39.106.61.71", "x-forwarded-proto": "javascript" }), FALLBACK) ===
    "http://39.106.61.71",
);

const middlewareSrc = readFileSync("src/middleware.ts", "utf8");
check(
  "middleware 登录重定向走 originFromHeaders（不再 clone req.nextUrl）",
  middlewareSrc.includes('from "@/lib/request-origin"') &&
    middlewareSrc.includes("originFromHeaders(") &&
    !/nextUrl\.clone\(\)/.test(middlewareSrc),
);

const sessionSrc = readFileSync("src/lib/session.ts", "utf8");
check(
  "session.ts 提供绝对地址的 redirectToLogin / publicOrigin",
  sessionSrc.includes("export async function publicOrigin") &&
    sessionSrc.includes("export async function redirectToLogin") &&
    sessionSrc.includes("originFromHeaders("),
);

/** 递归收集 src/app 下全部页面文件。 */
function collectPages(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) collectPages(full, out);
    else if (name.endsWith(".tsx") || name.endsWith(".ts")) out.push(full.replace(/\\/g, "/"));
  }
  return out;
}

// 相对路径的 redirect("/...") 在 next start -H 127.0.0.1 下会被补成内网地址；
// 登录跳转必须走 redirectToLogin（内部拼绝对 origin），其余重定向也要拼公有 origin。
const relativeRedirects = collectPages("src/app").filter((file) =>
  /(?:permanentRedirect|redirect)\(\s*[`"']\//.test(readFileSync(file, "utf8")),
);
check(
  "src/app 下不再使用相对路径 redirect()/permanentRedirect()",
  relativeRedirects.length === 0,
  `仍是相对路径：${relativeRedirects.join("、")}`,
);
