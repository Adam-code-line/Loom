import { readFileSync } from "node:fs";

import { check } from "./_harness";

/* ── 偏好层（块个性化定制方案 §12.5，期②）────────────────────────── */

// scope 语法是纯函数，直接跑行为断言；其余（API/存储/store）静态锁关键口径。
import { isValidPrefScope } from "@/lib/preferences/server";

check("scope 白名单：appearance 通过", isValidPrefScope("appearance"));
check("scope 白名单：notifications 通过（通知中心游标）", isValidPrefScope("notifications"));
check("scope 白名单：block:<kind> 通过（连字符/下标/数字）", isValidPrefScope("block:scene3d") && isValidPrefScope("block:form"));
check("scope 白名单：自由串 / 冒号注入 / 大写拒绝", !isValidPrefScope("chart") && !isValidPrefScope("block:a/b") && !isValidPrefScope("Block:chart"));

/* ── 存储与 API 口径 ─────────────────────────────────────────────── */
const serverSrc = readFileSync("src/lib/preferences/server.ts", "utf8");
check(
  "写路径整份覆盖 + version 自增（字段级合并语义归调用方）",
  serverSrc.includes("update: { json, version: { increment: 1 } }"),
);
check("唯一键(userId, scope) 在 schema（一张表两个用途）", readFileSync("prisma/schema.prisma", "utf8").includes("@@unique([userId, scope])"));
check("UserPref 表在基线迁移里（迁移链已压扁为 0_init）", readFileSync("prisma/migrations/0_init/migration.sql", "utf8").includes("CREATE TABLE \"UserPref\""));

const apiSrc = readFileSync("src/app/api/prefs/route.ts", "utf8");
check("GET 全量下发 + 坏 json 单条降级不拖死响应", apiSrc.includes("getUserPrefs") && apiSrc.includes("单条坏 json 降级"));
const scopeApiSrc = readFileSync("src/app/api/prefs/[scope]/route.ts", "utf8");
check(
  "PUT 校验 json 必须是对象 + scope 非法 400 + DELETE 清除",
  scopeApiSrc.includes("json 字段必须是对象") && scopeApiSrc.includes("jsonError") && scopeApiSrc.includes("DELETE"),
);

/* ── zustand store 三条规矩（方案 §12.4）────────────────────────── */
const storeSrc = readFileSync("src/lib/preferences/store.ts", "utf8");
check(" zustand create（v5 函数式调用）", storeSrc.includes('create<PrefsState>()'));
check(
  "规矩①：服务端是 source of truth，store 只是渲染合并快照（注释在案）",
  storeSrc.includes("source of truth") && storeSrc.includes("快照"),
);
check(
  "规矩②：不用 persist（主题真相在 localStorage + DOM class，不存第二份）",
  storeSrc.includes("不用 persist") && storeSrc.includes("mode.ts"),
);
check("规矩③：写路径本地先行（乐观）→ PUT，失败回滚", storeSrc.includes("乐观") && storeSrc.includes("失败回滚"));
check("消费入口是 selector 订阅（usePref 单 scope，其它偏好变化不重渲染）", storeSrc.includes("export function usePref(scope") && storeSrc.includes("usePrefsStore((s) => s.prefs[scope])"));
check("hydrate 幂等（loaded 门 + frozen 门：分享页冻结偏好后不再拉 /api/prefs），失败置 loaded 防止消费点重试打爆接口", storeSrc.includes("if (get().frozen || get().loaded) return") && storeSrc.includes("loaded: true"));

const menuSrc = readFileSync("src/components/auth/UserMenu.tsx", "utf8");
check("hydrate 挂 UserMenu（P4 起位于左轨底部，所有登录页共用）且判登录态", menuSrc.includes("useHydratePreferences(!isPending && Boolean(session?.user))"));

/* ── 应用壳（P4 织机壳）：用户区收进左轨、应用页统一包 AppShell ───── */
const headerSrc = readFileSync("src/components/layout/AppHeader.tsx", "utf8");
const railSrc = readFileSync("src/components/layout/Rail.tsx", "utf8");
check(
  "用户区收进左轨底部（P4：AppHeader 不再挂 HeaderUserArea，Rail 挂且登录态感知）",
  railSrc.includes("<HeaderUserArea />") && !headerSrc.includes("<HeaderUserArea"),
);
check(
  "应用页统一包 AppShell；对话页由 /c layout 收编；landing / 分享页不包",
  ["src/app/docs/all/page.tsx", "src/app/docs/wiki/page.tsx", "src/app/docs/[id]/page.tsx", "src/app/settings/page.tsx", "src/app/today/page.tsx", "src/app/docs/graph/page.tsx"].every(
    (p) => readFileSync(p, "utf8").includes("<AppShell"),
  ) &&
    readFileSync("src/app/c/layout.tsx", "utf8").includes("<AppShell") &&
    !readFileSync("src/app/page.tsx", "utf8").includes("AppShell") &&
    !readFileSync("src/app/p/[shareId]/page.tsx", "utf8").includes("AppShell"),
);
const docsPageSrc = readFileSync("src/app/docs/all/page.tsx", "utf8");
const docPageSrc = readFileSync("src/app/docs/[id]/page.tsx", "utf8");
const settingsSrc = readFileSync("src/app/settings/page.tsx", "utf8");
check(
  "知识区页面收编到统一顶栏（KnowledgeChrome），设置页仍用 AppHeader，对话页留自己的形态",
  docsPageSrc.includes("<KnowledgeChrome") &&
    docPageSrc.includes("<KnowledgeChrome") &&
    settingsSrc.includes("<AppHeader") &&
    !readFileSync("src/components/chat/ChatPanel.tsx", "utf8").includes("<AppHeader"),
);
check(
  "设置页返回走历史回退（无唯一父级，从任意页经用户菜单进入；外链直落回落兜底路由），阅读页面包屑固定回知识库",
  settingsSrc.includes("history: true") &&
    readFileSync("src/components/layout/BackButton.tsx", "utf8").includes("router.back()") &&
    // 面包屑拼接已抽到 documents/breadcrumb.ts（顺序置换修复），根固定为「知识库」。
    readFileSync("src/lib/documents/breadcrumb.ts", "utf8").includes(
      '{ label: "知识库", href: "/docs/wiki" }',
    ) &&
    docPageSrc.includes("buildDocBreadcrumb") &&
    !headerSrc.includes("router.back()"),
);
