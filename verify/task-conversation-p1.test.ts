/**
 * 任务对话分流与派发入口收敛（docs/05-对话与Agent/任务对话与对话内任务交互方案.md P1）。
 *
 * 锁四类契约：
 *   1. 会话关联任务摘要的挑选优先级（纯函数）；
 *   2. 会话类型 / 派发指令表的穷尽与编码（纯函数）；
 *   3. 会话归类的唯一写入口接线（源码契约：dispatch_task 与消息同步都走 attach）；
 *   4. 派发按钮不再直接 POST 建任务（源码契约：全部改跳对话）。
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildConversationTaskSummaries,
  type ConversationTaskRow,
} from "../src/lib/agent/conversation-summary";
import {
  TASK_CHAT_PROMPTS,
  compileTopicPrompt,
  taskChatHref,
} from "../src/lib/agent/chat-prompts";
import { TASK_KINDS } from "../src/lib/agent/types";
import {
  CONVERSATION_KINDS,
  isConversationKind,
} from "../src/lib/chat/types";

const root = process.cwd();
const read = (relative: string) => readFileSync(path.join(root, relative), "utf8");

const taskRow = (
  overrides: Partial<ConversationTaskRow> & Pick<ConversationTaskRow, "id">,
): ConversationTaskRow => ({
  kind: "inbox_triage",
  status: "done",
  conversationId: "c1",
  createdAt: 1,
  ...overrides,
});

describe("会话关联任务摘要（纯函数）", () => {
  it("优先级：运行中 > 待签收（有 pending）> 失败 > 其他待签收 > 最近一条", () => {
    const tasks: ConversationTaskRow[] = [
      taskRow({ id: "done-new", status: "done", createdAt: 100 }),
      taskRow({ id: "failed-old", status: "failed", createdAt: 10 }),
      taskRow({ id: "review-no-pending", status: "awaiting_review", createdAt: 50 }),
      taskRow({ id: "review-pending", status: "awaiting_review", createdAt: 20 }),
      taskRow({ id: "running", status: "running", createdAt: 5 }),
      taskRow({ id: "queued", status: "queued", createdAt: 1 }),
    ];
    const summaries = buildConversationTaskSummaries(
      tasks,
      new Map([["review-pending", 3]]),
    );
    const picked = summaries.get("c1");
    expect(picked).toEqual({
      id: "running",
      kind: "inbox_triage",
      status: "running",
      pendingProposals: 0,
    });

    // 没有运行中时，有待签收提案的 awaiting_review 优先于失败与普通 done。
    const withoutRunning = buildConversationTaskSummaries(
      tasks.filter((task) => task.id !== "running" && task.id !== "queued"),
      new Map([["review-pending", 3]]),
    );
    expect(withoutRunning.get("c1")?.id).toBe("review-pending");
    expect(withoutRunning.get("c1")?.pendingProposals).toBe(3);
  });

  it("同优先级取最新；没有 conversationId 的任务不参与", () => {
    const summaries = buildConversationTaskSummaries(
      [
        taskRow({ id: "old", status: "done", createdAt: 10 }),
        taskRow({ id: "new", status: "done", createdAt: 20 }),
        taskRow({ id: "orphan", status: "running", conversationId: null, createdAt: 99 }),
      ],
      new Map(),
    );
    expect(summaries.get("c1")?.id).toBe("new");
    expect(summaries.size).toBe(1);
  });

  it("多个会话各自挑选，互不影响", () => {
    const summaries = buildConversationTaskSummaries(
      [
        taskRow({ id: "t1", conversationId: "c1", status: "failed" }),
        taskRow({ id: "t2", conversationId: "c2", status: "done" }),
        taskRow({ id: "t3", conversationId: "c2", status: "awaiting_review", createdAt: 2 }),
      ],
      new Map([["t3", 1]]),
    );
    expect(summaries.get("c1")?.id).toBe("t1");
    expect(summaries.get("c2")?.id).toBe("t3");
  });
});

describe("会话类型与派发指令表", () => {
  it("会话类型只有 chat / task，未知值集中降级为 chat", () => {
    expect([...CONVERSATION_KINDS]).toEqual(["chat", "task"]);
    expect(isConversationKind("task")).toBe(true);
    expect(isConversationKind("chat")).toBe(true);
    expect(isConversationKind("space")).toBe(false);
    expect(isConversationKind(null)).toBe(false);
  });

  it("每个 TaskKind 都有非空对话指令（custom 是前缀）", () => {
    for (const kind of TASK_KINDS) {
      expect(TASK_CHAT_PROMPTS[kind]?.length ?? 0).toBeGreaterThan(0);
    }
  });

  it("跳转链接对指令做编码，编译主题指令带上标签", () => {
    const href = taskChatHref(compileTopicPrompt("索引树"));
    expect(href.startsWith("/c/new?q=")).toBe(true);
    expect(decodeURIComponent(href)).toContain("「索引树」");
  });
});

describe("P1 源码契约", () => {
  it("会话归类走唯一写入口：dispatch_task 与消息同步都调用 attachTaskToConversation", () => {
    const chatTool = read("src/lib/agent/chat-tool.ts");
    expect(chatTool).toContain("attachTaskToConversation");
    expect(chatTool).toContain("wiki_organize 整理索引结构");

    const messagesRoute = read("src/app/api/conversations/[id]/messages/route.ts");
    expect(messagesRoute).toContain("attachTaskToConversation");
    expect(messagesRoute).toContain("taskIdsFromMessages");

    const link = read("src/lib/agent/conversation-link.ts");
    expect(link).toContain("kind: { not: \"task\" }");
    expect(link).toContain("conversationId: null");
  });

  it("会话列表接口返回 kind / task 摘要，并支持按 kind 筛选", () => {
    const route = read("src/app/api/conversations/route.ts");
    expect(route).toContain("kindFilter");
    expect(route).toContain("buildConversationTaskSummaries");
    expect(route).toContain("truncated");
    expect(route).toContain("IN_FLIGHT_TASK_STATUSES");
  });

  it("侧栏具备全部 / 对话 / 任务筛选与任务状态展示", () => {
    const sidebar = read("src/components/chat/SidebarContent.tsx");
    expect(sidebar).toContain("全部");
    expect(sidebar).toContain("对话");
    expect(sidebar).toContain("任务");
    expect(sidebar).toContain("待签收");
    expect(sidebar).toContain("taskKindIcon");
    expect(sidebar).toContain("conversationsKey(filter)");
  });

  it("派发按钮统一改为带指令跳对话，不再直接建任务", () => {
    const files = [
      "src/components/tasks/SuggestionBar.tsx",
      "src/components/tasks/QuickDispatch.tsx",
      "src/components/docs/DocAgentActions.tsx",
      "src/components/wiki/WikiOrganizeButton.tsx",
      "src/components/wiki/CompileTopicButton.tsx",
    ];
    for (const file of files) {
      const source = read(file);
      expect(source, `${file} 不应再直接 fetch 建任务接口`).not.toMatch(
        /fetch\(\s*[`"']\/api\/agent\/tasks/,
      );
      expect(source, `${file} 应跳转到对话`).toContain("taskChatHref");
    }

    const workbench = read("src/app/today/TasksWorkbench.tsx");
    expect(workbench).not.toContain("TaskComposer");
    expect(workbench).not.toContain("模板任务");
  });
});
