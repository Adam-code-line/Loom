/**
 * 上线准备 P1 的守卫测试（docs/06-工程与基础设施/上线前准备方案.md §1.3 / §2.2）。
 *
 *   npx vitest run verify/auth-guard.test.ts
 *
 * 覆盖三类断言：
 *   1. **路由过闸静态扫描**——每个 API 路由与受保护页面必须显式调
 *      requireUser / sessionUser，白名单（公开端点）逐个列名。
 *      这是"新加路由忘了过闸"的唯一系统性拦截点：静态扫描抓的是
 *      import 与调用，比人肉 review 靠谱；
 *   2. **限流器行为**——窗口内放行/超限拒绝/窗口滚动恢复；
 *   3. **越权矩阵**——requireUser/sessionUser 存在性之上的语义测试
 *      放在真实服务里做（需要 HTTP + 会话，属 P2 的 E2E），这里守
 *      "闸门必须存在"这一层。
 */
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

import { check } from "./_harness";
import { rateLimit, resetRateLimits } from "../src/lib/rate-limit";

/** 递归收集目录下所有 route.ts / page.tsx 的相对路径。 */
function collectFiles(dir: string, base: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const rel = join(base, name);
    if (statSync(full).isDirectory()) collectFiles(full, rel, out);
    else out.push(rel.replace(/\\/g, "/"));
  }
  return out;
}

const API_ROUTES = collectFiles("src/app/api", "src/app/api").filter((f) =>
  f.endsWith("route.ts"),
);
const PAGES = collectFiles("src/app", "src/app").filter((f) => f.endsWith("page.tsx"));

// ── 1. API 路由过闸 ──────────────────────────────────────────────────
// 白名单：公开端点，逐个列名（新增公开端点必须在这里登记，登记即审查）。
const PUBLIC_API = new Set([
  "src/app/api/auth/[...all]/route.ts", // better-auth：自带 origin 校验与会话管理
  "src/app/api/models/route.ts", // 模型清单：纯 Registry 元数据，无 key 无用户数据
  "src/app/api/extensions/route.ts", // 扩展清单：无用户数据
  // 部署规范化：存活 + 数据库可达 + 构建 sha；只吐状态，不吐环境变量/错误栈/用户数据
  "src/app/api/health/route.ts",
  // D3 附件读取：公开分享页的图片要能匿名显示，所以不能强制 requireUser；
  // 路由内部自己做 owner → 文档可见性 → shareId 三级校验，无权一律 404。
  "src/app/api/attachments/[id]/route.ts",
  // MCP / REST 外部接入：身份来自个人访问令牌（Bearer），不是浏览器会话；
  // 路由内部 requireMcpToken 现查令牌哈希 + 作用域，越权 401/403。
  "src/app/api/mcp/route.ts",
  "src/app/api/external/context/route.ts",
  // 外部内容投递入口（docs/05-对话与Agent/外部内容投递入口方案.md §4）：同样 Bearer + inbox-write。
  "src/app/api/external/inbox/route.ts",
  "src/app/api/external/clip/route.ts",
]);

const unguardedApis = API_ROUTES.filter((file) => {
  if (PUBLIC_API.has(file)) return false;
  const src = readFileSync(file, "utf8");
  return !src.includes("requireUser");
});
check(
  `全部 ${API_ROUTES.length} 个 API 路由都过登录闸（或显式登记白名单）`,
  unguardedApis.length === 0,
  `未过闸：${unguardedApis.join("、")}`,
);

// 白名单里的文件必须真实存在：路由改名/删除后，白名单不能留着僵尸条目。
const missingPublic = [...PUBLIC_API].filter((f) => !API_ROUTES.includes(f));
check(
  "公开端点白名单没有僵尸条目",
  missingPublic.length === 0,
  `白名单里不存在的路由：${missingPublic.join("、")}`,
);

// 令牌型白名单不能变成"忘了鉴权"的后门：必须真的走 requireMcpToken。
const TOKEN_APIS = [
  "src/app/api/mcp/route.ts",
  "src/app/api/external/context/route.ts",
  "src/app/api/external/inbox/route.ts",
  "src/app/api/external/clip/route.ts",
];
// 健康检查端点公开但不能变成信息泄露面：必须禁缓存、必须探库、不吐配置与错误细节。
const healthSrc = readFileSync("src/app/api/health/route.ts", "utf8");
check(
  "健康检查端点公开且只吐状态（no-store + 数据库探活，不吐配置/错误细节）",
  healthSrc.includes('"no-store"') &&
    healthSrc.includes("$queryRaw") &&
    !healthSrc.includes("DATABASE_URL") &&
    !healthSrc.includes("error.message"),
  "健康检查端点缺少禁缓存/探库或疑似输出敏感信息",
);

const missingTokenGuard = TOKEN_APIS.filter(
  (file) => !readFileSync(file, "utf8").includes("requireMcpToken"),
);
check(
  "令牌型端点都走 Bearer 鉴权（不是公开端点）",
  missingTokenGuard.length === 0,
  `缺 Bearer 鉴权：${missingTokenGuard.join("、")}`,
);

// ── 2. 受保护页面过闸 ────────────────────────────────────────────────
// 公开页面：落地页 / 登录页 / 公开分享页（/c/new 页内也校验真实会话——
// cookie 失效时跳登录，不能只靠 middleware 探 cookie 存在性）。
const PUBLIC_PAGES = new Set([
  "src/app/page.tsx",
  "src/app/login/page.tsx",
  "src/app/p/[shareId]/page.tsx",
  "src/app/settings/extensions/page.tsx", // 纯客户端页，数据走 /api/extensions
  // 纯重定向页（B5：/tasks → /today?view=all），不读数据、不渲染内容。
  "src/app/tasks/page.tsx",
  // /docs → /docs/wiki 的 308 重定向，不读数据、不渲染内容。
  "src/app/docs/page.tsx",
  // 演示种子页（智库可感知方案 C）：内容是编译进包里的静态示例，无用户数据。
  "src/app/docs/seed/[slug]/page.tsx",
]);

const unguardedPages = PAGES.filter((file) => {
  if (PUBLIC_PAGES.has(file)) return false;
  const src = readFileSync(file, "utf8");
  return !src.includes("sessionUser");
});
check(
  `全部 ${PAGES.length} 个 RSC 页面都过登录闸（或显式登记白名单）`,
  unguardedPages.length === 0,
  `未过闸：${unguardedPages.join("、")}`,
);

// ── 3. 归属过滤的关键路径抽查 ────────────────────────────────────────
// 过了登录闸不等于带了归属过滤——抽查最容易被漏的"id 型路由"。
// 团队协作 P0 后文档路由的归属从裸 ownerId 升级为可见性谓词
// （lib/documents/access.ts），两种写法都算过了闸。
const OWNERSHIP_SPOTS = [
  "src/app/api/conversations/[id]/route.ts",
  "src/app/api/conversations/[id]/messages/route.ts",
  "src/app/api/documents/[id]/route.ts",
  "src/app/api/documents/[id]/publish/route.ts",
];
const missingOwner = OWNERSHIP_SPOTS.filter((file) => {
  const src = readFileSync(file, "utf8");
  return !src.includes("ownerId") && !src.includes("docVisibleWhere");
});
check(
  `归属过滤抽查（${OWNERSHIP_SPOTS.length} 个 id 型路由都带 ownerId 或可见性谓词）`,
  missingOwner.length === 0,
  `缺归属过滤：${missingOwner.join("、")}`,
);

// chat 的钱包防护：输入上限与限流必须在场。
const chatSrc = readFileSync("src/app/api/chat/route.ts", "utf8");
check(
  "chat 路由有输入上限 + maxTokens 钳制 + 限流 + 模型白名单",
  chatSrc.includes("MAX_MESSAGES") &&
    chatSrc.includes("MAX_TOKENS") &&
    chatSrc.includes("rateLimit") &&
    chatSrc.includes("模型不在可用清单"),
);

// ── 4. 限流器行为 ────────────────────────────────────────────────────
resetRateLimits();
check("窗口内第 1 次放行", rateLimit("test:a", 3, 60_000).ok);
check("窗口内第 2 次放行", rateLimit("test:a", 3, 60_000).ok);
check("窗口内第 3 次放行（恰在上限）", rateLimit("test:a", 3, 60_000).ok);
check("超过窗口上限被拒", !rateLimit("test:a", 3, 60_000).ok);
const rejected = rateLimit("test:a", 3, 60_000);
check("拒绝时带 Retry-After（秒）", rejected.retryAfter > 0 && rejected.retryAfter <= 60);

// 不同 key 互不影响。
check("不同 key 各自计数", rateLimit("test:b", 3, 60_000).ok);

// 窗口滚过即恢复（用极短窗口 + 忙等一眼就能验）。
resetRateLimits();
check("短窗口第一次放行", rateLimit("test:c", 1, 5).ok);
check("窗口内第二次被拒", !rateLimit("test:c", 1, 5).ok);
const waitUntil = Date.now() + 8;
while (Date.now() < waitUntil) {
  /* 等窗口滚过 */
}
check("窗口滚过后恢复放行", rateLimit("test:c", 1, 5).ok);
resetRateLimits();
