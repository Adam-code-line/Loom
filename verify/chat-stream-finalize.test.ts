/**
 * 「正在思考」空转回归守卫（2026-12-26 用户反馈）。
 *
 * 症状：公网只配了 qwen，Auto 却把请求发给没配 Key 的默认供应商；报错之后
 * 气泡仍停在「正在思考… 已等待 Ns」永远不下去。
 *
 * 根因两条：
 *   1. Auto 的落点写死在客户端（DeepSeek Flash），目录到达前必然落到它；
 *   2. 等待态的判据是 `!done && !content`，而错误帧 / 断流都不会写 done ——
 *      这条助手消息永远停在"生成中"。
 *
 * 本文件守住第 2 条的修复：收尾必须能把助手消息落地（有正文 → done；
 * 一个字都没有 → 整条移除），并且路由端要有看门狗与凭据闸门。
 */
import { readFileSync } from "node:fs";

import { finalizeAssistantMessage } from "../src/lib/chat/stream-finalize";
import type { ChatMessage } from "../src/lib/chat/types";

import { check } from "./_harness";

const base: ChatMessage = {
  id: "msg_a",
  role: "assistant",
  content: "",
  createdAt: 1,
  done: false,
};

const user: ChatMessage = {
  id: "msg_u",
  role: "user",
  content: "你好",
  createdAt: 0,
};

check(
  "一个字都没产出：整条移除（不留永远转圈的空白气泡）",
  finalizeAssistantMessage([user, base], base.id).length === 1,
);

check(
  "有正文但没收到 done 帧：标记为已结束并保留内容",
  (() => {
    const result = finalizeAssistantMessage(
      [{ ...base, content: "已经吐了一半" }],
      base.id,
    );
    return result.length === 1 && result[0].done === true && result[0].content === "已经吐了一半";
  })(),
);

check(
  "已经 done 的消息不被重复改写（同一引用返回）",
  (() => {
    const messages = [{ ...base, content: "完整回答", done: true }];
    return finalizeAssistantMessage(messages, base.id) === messages;
  })(),
);

check(
  "挂了任务卡的空回答保留（任务卡本身就是要展示的结果）",
  (() => {
    const withTask: ChatMessage = {
      ...base,
      task: { id: "task_1", kind: "lint_audit", goal: "体检" },
    };
    const result = finalizeAssistantMessage([withTask], base.id);
    return result.length === 1 && result[0].done === true;
  })(),
);

/* ---- 接线守卫：收尾逻辑必须真的挂在流结束的兜底路径上 ---- */

const hookSource = readFileSync(
  new URL("../src/lib/hooks/use-chat-stream.ts", import.meta.url),
  "utf8",
);
const routeSource = readFileSync(
  new URL("../src/app/api/chat/route.ts", import.meta.url),
  "utf8",
);

check(
  "useChatStream 在 finally 里收尾助手消息（断流 / 出错都走这条路）",
  hookSource.includes("finalizeAssistantMessage(prev, assistantId)") &&
    hookSource.indexOf("finalizeAssistantMessage(prev, assistantId)") >
      hookSource.indexOf("} finally {"),
);

check(
  "建流前的 JSON 错误体要带出原因（不只显示 HTTP 码）",
  hookSource.includes("detail?.error ?? `聊天流请求失败：HTTP ${res.status}`"),
);

check(
  "上游看门狗：首帧 / 空闲两档超时都在路由里",
  routeSource.includes("UPSTREAM_FIRST_FRAME_TIMEOUT_MS") &&
    routeSource.includes("UPSTREAM_IDLE_TIMEOUT_MS") &&
    routeSource.includes("armWatchdog()"),
);

check(
  "错误帧之后必须补 done 帧（显式结束这一轮）",
  routeSource.includes("write({ error: message })") &&
    routeSource.includes("write({ done: true, usage })"),
);

check(
  "未配置凭据的供应商在建流之前就回 4xx",
  routeSource.includes("provider.isConfigured?.() === false"),
);
