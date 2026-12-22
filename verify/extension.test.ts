/**
 * 浏览器扩展 D1 + 方案 B（页内提取）的守卫
 * （docs/05-对话与Agent/外部内容投递入口方案.md §5；公网剪藏失败分析与改进方案.md §6）。
 *
 *   npx vitest run verify/extension.test.ts
 *
 * 不启动浏览器（打包扩展的自动化成本高且脆弱），锁可静态验证的契约：
 *   1. 清单权限最小：只有 contextMenus / storage / activeTab / scripting，无 `<all_urls>`、
 *      无常驻 content script，域名权限运行时申请；
 *   2. 三个右键动作都在：选中文字 / 当前页面（服务端抓取）/ 当前页正文（页内提取）；
 *   3. 页内提取走 activeTab + scripting 注入经典脚本（Readability.js + extract.js，
 *      无 ESM 语法），contentFormat: "html"，为空时回退 /api/external/clip；
 *   4. 凭据只放 storage，请求带 Bearer，不调用读接口；
 *   5. 构建接线（pnpm ext:build，复制 Readability.js）存在。
 */
import { existsSync, readFileSync } from "node:fs";

import { check } from "./_harness";

const manifest = JSON.parse(readFileSync("extension/manifest.json", "utf8")) as {
  manifest_version: number;
  permissions?: string[];
  host_permissions?: string[];
  optional_host_permissions?: string[];
  content_scripts?: unknown[];
  background?: { service_worker?: string; type?: string };
  action?: { default_popup?: string };
};

check("MV3 清单", manifest.manifest_version === 3);
check(
  "基础权限只有 contextMenus / storage / activeTab / scripting",
  JSON.stringify([...(manifest.permissions ?? [])].sort()) ===
    JSON.stringify(["activeTab", "contextMenus", "scripting", "storage"]),
);
check(
  "不申请 <all_urls>（静态 host_permissions 为空）",
  !(manifest.host_permissions ?? []).some((p) => p.includes("<all_urls>") || p === "*://*/*") &&
    (manifest.host_permissions ?? []).length === 0,
);
check("没有常驻 content script（只在用户点击时注入）", manifest.content_scripts === undefined);
check(
  "域名权限走运行时申请（optional_host_permissions）",
  (manifest.optional_host_permissions ?? []).includes("https://*/*"),
);
check(
  "service worker 以模块方式加载 + 弹窗入口存在",
  manifest.background?.service_worker === "background.js" &&
    manifest.background?.type === "module" &&
    manifest.action?.default_popup === "popup.html",
);

const background = readFileSync("extension/src/background.ts", "utf8");
check(
  "三个右键动作都在（选中文字 / 当前页面 / 当前页正文）",
  background.includes("保存选中文字到 Loom") &&
    background.includes("保存当前页面到 Loom") &&
    background.includes("剪藏当前页正文到 Loom"),
);
check(
  "选中文字 → 正文端点；当前页面 → URL 端点",
  background.includes('"/api/external/inbox"') && background.includes('"/api/external/clip"'),
);
check("选中文字带页面 URL 做溯源", background.includes("sourceUrl: pageUrl"));
check(
  "选中文字请求带独立幂等键",
  background.includes("idempotencyKey: await selectionIdempotencyKey(pageUrl, content)"),
);
check("扩展来源在审计里可区分", background.includes('source: "extension"'));
check(
  "当前页正文：activeTab + scripting 注入 Readability.js 与 extract.js",
  background.includes("chrome.scripting.executeScript") &&
    background.includes('["Readability.js", "extract.js"]'),
);
check(
  "当前页正文：以 contentFormat html 投递 inbox（不带 idempotencyKey，走 URL 键）",
  background.includes('contentFormat: "html"') && background.includes("extractPageContent(tab.id)"),
);
check(
  "页内提取为空 / 失败时回退服务端抓取（同 URL 幂等键不出副本）",
  background.includes("/api/external/clip") &&
    background.includes("页内没提取到正文，服务端抓取也失败"),
);
check(
  "非 http(s) 页面直接报错、不投递",
  background.includes("只支持 http/https 网页") && background.includes("/^https?:\\/\\//i.test(pageUrl)"),
);

const extractSrc = readFileSync("extension/src/extract.ts", "utf8");
check(
  "注入脚本是无 ESM 语法的经典脚本（executeScript files 不能带 import/export）",
  !/^\s*(import|export)\b/m.test(extractSrc),
);
check(
  "注入脚本用克隆 DOM + Readability 提取并回传结果（附带交互节点数供降级提示）",
  extractSrc.includes("document.cloneNode(true)") &&
    extractSrc.includes("new Readability(") &&
    extractSrc.includes("return { ok: true, title, content, embeddedCount }"),
);

const chromeDts = readFileSync("extension/src/chrome.d.ts", "utf8");
check(
  "Chrome 类型声明补了 scripting.executeScript",
  chromeDts.includes("namespace scripting") && chromeDts.includes("function executeScript"),
);

const config = readFileSync("extension/src/config.ts", "utf8");
check(
  "选中文字的 selection: 键由页面 URL + 正文哈希得出",
  config.includes("export async function selectionIdempotencyKey") &&
    config.includes("crypto.subtle.digest") &&
    config.includes("return `selection:${hex}`"),
);
check("请求带 Bearer 令牌", config.includes("authorization: `Bearer ${settings.token}`"));
check("令牌存 chrome.storage.local（不落 cookies）", config.includes("chrome.storage.local"));
check(
  "只申请用户填写的实例域名（originPattern）",
  config.includes("new URL(baseUrl).origin") && config.includes("chrome.permissions.request"),
);
check("不调用读接口（只投递）", !config.includes("/api/mcp") && !config.includes("/api/external/context"));

const popup = readFileSync("extension/src/popup.ts", "utf8");
check(
  "弹窗可配置地址/令牌、保存、清除",
  ["base-url", "token", "save", "clear"].every((id) => popup.includes(`"${id}"`)) &&
    popup.includes("ensureOriginPermission"),
);
check("弹窗支持手动投递（正文/标题/标签）", popup.includes("tagsInput") && popup.includes("tags,"));

check(
  "构建脚本接线（ext:build / ext:typecheck）",
  readFileSync("package.json", "utf8").includes('"ext:build"') &&
    readFileSync("package.json", "utf8").includes('"ext:typecheck"'),
);
const buildSrc = readFileSync("extension/build.mjs", "utf8");
check(
  "构建时从 node_modules 复制 Readability.js 到 dist（经典脚本，供注入）",
  buildSrc.includes("@mozilla") &&
    buildSrc.includes("Readability.js") &&
    buildSrc.includes("cpSync"),
);
check(
  "独立 tsconfig（扩展不混进 Next 的 tsc）",
  existsSync("extension/tsconfig.json") &&
    readFileSync("tsconfig.json", "utf8").includes('"extension"'),
);
const extReadme = readFileSync("extension/README.md", "utf8");
check(
  "安装说明写明加载 extension/dist + 新菜单与 scripting 权限",
  extReadme.includes("extension/dist") &&
    extReadme.includes("剪藏当前页正文") &&
    extReadme.includes("scripting"),
);
