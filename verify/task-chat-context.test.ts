/**
 * 任务会话追问上下文（docs/05-对话与Agent/任务对话与对话内任务交互方案.md P3）。
 *
 * 锁三件事：
 *   1. 纯装配函数：最近 3 条任务、每条前 6 条提案（待签收优先）、理由截断、不出现正文；
 *   2. 只在任务会话注入（loader 按会话 kind 早退），注入失败不打断对话；
 *   3. 提示词写死红线：签收 / 拒绝只能由用户操作，模型不代签。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  MAX_CONTEXT_PROPOSALS_PER_TASK,
  MAX_CONTEXT_TASKS,
  TASK_CHAT_CONTEXT_HEADER,
  buildTaskConversationContext,
  type TaskChatRow,
} from "../src/lib/agent/task-chat-context";

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

const proposal = (
  id: string,
  overrides: Partial<TaskChatRow["proposals"][number]> = {},
) => ({
  id,
  kind: "tag_suggestions",
  status: "pending",
  rationale: "补上主题标签",
  createdAt: 1,
  ...overrides,
});

const task = (overrides: Partial<TaskChatRow> & Pick<TaskChatRow, "id">): TaskChatRow => ({
  kind: "inbox_triage",
  goal: "整理收件箱里的草稿",
  status: "awaiting_review",
  summary: "整理完成，产出 2 条提案",
  createdAt: 1,
  proposals: [],
  ...overrides,
});

describe("任务会话上下文（纯函数）", () => {
  it("没有任务时不注入空节", () => {
    expect(buildTaskConversationContext([])).toBeNull();
  });

  it("列最近 3 条任务；提案待签收优先、每条最多 6 条，理由截断", () => {
    const tasks: TaskChatRow[] = Array.from({ length: 5 }, (_, index) =>
      task({
        id: `tsk0000${index + 1}`,
        createdAt: index + 1,
        proposals:
          index === 4
            ? [
                proposal("acpt0001", { status: "accepted", createdAt: 99 }),
                ...Array.from({ length: 8 }, (_, i) =>
                  proposal(`pend000${i + 1}`, {
                    createdAt: 10 - i,
                    rationale: `理由${i + 1} ${"长".repeat(120)}`,
                  }),
                ),
              ]
            : [],
      }),
    );

    const text = buildTaskConversationContext(tasks);
    expect(text).not.toBeNull();
    expect(text!.startsWith(TASK_CHAT_CONTEXT_HEADER)).toBe(true);
    // 最新 3 条（tsk00005 / tsk00004 / tsk00003），更早的不出现
    expect(text).toContain("tsk00005");
    expect(text).toContain("tsk00003");
    expect(text).not.toContain("tsk00002");
    expect(text).not.toContain("tsk00001");
    expect(text).toContain("收件箱整理");
    expect(text).toContain("待签收");
    // 待签收优先：8 条 pending 中列 6 条，已接受的排不进来
    expect(text).toContain("待签收 8 / 共 9 条");
    expect(text).toContain("pend0001");
    expect(text).not.toContain("pend0007");
    expect(text).not.toContain("acpt0001");
    // 长理由截断
    expect(text).toContain("…");
    expect(text!.split("\n").filter((line) => line.includes("pend000")).length).toBe(
      MAX_CONTEXT_PROPOSALS_PER_TASK,
    );
    // 任务数上限常量与输出一致
    expect(
      text!.split("\n").filter((line) => line.startsWith("- 任务 #")).length,
    ).toBe(MAX_CONTEXT_TASKS);
  });

  it("未知 kind / 状态集中降级，不崩", () => {
    const text = buildTaskConversationContext([
      task({
        id: "t1",
        kind: "future_kind",
        status: "future_status",
        proposals: [proposal("p1", { kind: "future_proposal", status: "future" })],
      }),
    ]);
    expect(text).toContain("future_kind");
    expect(text).toContain("future_proposal");
    expect(text).toContain("已处理");
  });

  it("明确写死：模型不能代签，可生成跟进任务", () => {
    const text = buildTaskConversationContext([task({ id: "t1" })]);
    expect(text).toContain("不能代签");
    expect(text).toContain("dispatch_task");
    expect(text).toContain("跟进任务");
  });
});

describe("P3 源码契约", () => {
  it("chat 路由注入任务会话上下文，失败留痕不打断对话", () => {
    const route = read("src/app/api/chat/route.ts");
    expect(route).toContain("loadTaskConversationContext");
    expect(route).toContain("appendSystemSection(messages, taskSection)");
    expect(route).toContain("chat.task_context");

    const loader = read("src/lib/agent/task-chat-context.server.ts");
    expect(loader).toContain("kind !== \"task\"");
    expect(loader).toContain("buildTaskConversationContext");

    const observability = read("src/lib/observability.ts");
    expect(observability).toContain('"chat.task_context"');
  });

  it("提示词与工具描述写明追问 / 跟进任务与不代签", () => {
    const prompt = read("src/lib/chat/system-prompt.ts");
    expect(prompt).toContain("本会话后台任务摘要");
    expect(prompt).toContain("跟进任务");
    expect(prompt).toContain("不能代签");

    const tool = read("src/lib/agent/chat-tool.ts");
    expect(tool).toContain("跟进任务");
    expect(tool).toContain("不要代签");
  });
});
