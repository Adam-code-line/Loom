/**
 * 新对话首轮"回答完闪回空对话"回归守卫。
 *
 * 根因：首轮落库后 `useConversationSync` 用 `history.replaceState` 把地址栏从
 * `/c/new` 换成 `/c/<id>`；Next 15 给 replaceState 打了补丁，会同步更新
 * `usePathname()`。PageTransition 若直接拿 pathname 当 key，整个 ChatPanel 会被
 * 重挂，`useChatStream` 的 messages 清空 → 闪回空对话界面。
 *
 * 契约：`/c/new` 与 `/c/<id>` 必须落到同一个转场 key（同一张页面不重挂），
 * 其它路由仍按各自 pathname 切换（保持原有淡入转场）。
 */
import { readFileSync } from "node:fs";

import { check } from "./_harness";
import { pageTransitionKey } from "../src/components/layout/PageTransition";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

check(
  "PageTransition 不再直接用 pathname 当 remount key",
  !read("src/components/layout/PageTransition.tsx").includes("key={pathname}"),
);
check(
  "新对话原地换地址栏（/c/new → /c/<id>）不会触发转场重挂",
  pageTransitionKey("/c/new") === pageTransitionKey("/c/conv_123"),
);
check(
  "不同会话仍视为同一张对话页（切换会话由 ChatStream 的 key 负责）",
  pageTransitionKey("/c/conv_a") === pageTransitionKey("/c/conv_b"),
);
check(
  "其它路由仍按 pathname 区分转场（进入对话区 / 文档区会淡入）",
  pageTransitionKey("/c/new") !== pageTransitionKey("/docs/all") &&
    pageTransitionKey("/docs/all") === "/docs/all" &&
    pageTransitionKey("/docs/a") !== pageTransitionKey("/docs/b"),
);
