/**
 * 对话 → Agent 状态回流契约（docs/05-对话与Agent/对话与Agent边界收敛方案.md B1）。
 *
 * 只测纯函数与提示词，不拉数据库、不调模型：
 *   - dispatch_task 的 meta → 状态帧 → 消息任务引用的翻译；
 *   - 系统提示词里的三档分工（回答 / wiki_upsert / dispatch_task）。
 */
import { buildChatSystemPrompt } from "../src/lib/chat/system-prompt";
import {
  taskFrameFromToolMeta,
  taskIdsFromMessages,
  taskRefFromStatus,
} from "../src/lib/chat/agent-task";

import { check } from "./_harness";

const withTools = buildChatSystemPrompt("帮我整理一下收件箱", true);
const withoutTools = buildChatSystemPrompt("帮我整理一下收件箱", false);

check(
  "有工具的轮次：提示词同时讲 wiki_upsert 与 dispatch_task（含整理索引）",
  withTools.includes("wiki_upsert") &&
    withTools.includes("dispatch_task") &&
    withTools.includes("待签收提案") &&
    withTools.includes("整理索引结构") &&
    withTools.includes("跟进任务") &&
    withTools.includes("不能代签"),
  withTools.slice(-600),
);

check(
  "消息同步能从 task meta 里取出待回绑的任务 id（去重）",
  (() => {
    const ids = taskIdsFromMessages([
      {
        id: "m1",
        role: "assistant",
        content: "",
        createdAt: 0,
        task: {
          id: "task_a",
          kind: "inbox_triage",
          label: "收件箱整理",
          goal: "整理",
        },
      },
      {
        id: "m2",
        role: "assistant",
        content: "",
        createdAt: 0,
        task: { id: "task_a", kind: "inbox_triage", label: "收件箱整理", goal: "整理" },
      },
      {
        id: "m3",
        role: "assistant",
        content: "",
        createdAt: 0,
        task: { id: "task_b", kind: "wiki_organize", label: "整理索引", goal: "整理" },
      },
      { id: "m4", role: "user", content: "普通消息", createdAt: 0 },
    ]);
    return ids.length === 2 && ids.includes("task_a") && ids.includes("task_b");
  })(),
);

check(
  "无工具的轮次：不注入派发指引（提了也调不了）",
  !withoutTools.includes("dispatch_task") && !withoutTools.includes("wiki_upsert"),
);

check(
  "dispatch_task 的真实 meta 能翻译成任务帧",
  (() => {
    const frame = taskFrameFromToolMeta({
      taskId: "task_123",
      kind: "inbox_triage",
      label: "收件箱整理",
      goal: "整理草稿",
    });
    return (
      frame?.stage === "task_dispatched" &&
      frame.taskId === "task_123" &&
      frame.kind === "inbox_triage" &&
      frame.label === "收件箱整理" &&
      frame.goal === "整理草稿"
    );
  })(),
);

check(
  "形状不对的 meta 不发坏帧",
  taskFrameFromToolMeta(null) === null &&
    taskFrameFromToolMeta({}) === null &&
    taskFrameFromToolMeta({ taskId: "" }) === null &&
    taskFrameFromToolMeta("task_123") === null,
);

check(
  "任务帧能挂到消息上；其它状态帧返回 null",
  (() => {
    const ref = taskRefFromStatus({
      stage: "task_dispatched",
      taskId: "task_123",
      kind: "lint_audit",
      label: "文档体检",
      goal: "体检全库",
    });
    return (
      ref?.id === "task_123" &&
      ref.kind === "lint_audit" &&
      ref.label === "文档体检" &&
      ref.goal === "体检全库" &&
      taskRefFromStatus({ stage: "context_search" }) === null &&
      taskRefFromStatus(null) === null
    );
  })(),
);
