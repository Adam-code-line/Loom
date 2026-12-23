import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  appendFilesToMessage,
  splitAttachedFiles,
} from "../src/lib/chat/file-attachments";
import { extractConversationSources } from "../src/lib/chat/conversation-sources";
import { buildTaskBoardCards, type TaskBoard } from "../src/lib/agent/task-board";
import type { ChatMessage } from "../src/lib/chat/types";

function userMessage(partial: Partial<ChatMessage> & Pick<ChatMessage, "id" | "content">): ChatMessage {
  return {
    role: "user",
    createdAt: 100,
    ...partial,
  };
}

const baseBoard: TaskBoard = {
  active: [
    {
      id: "t1",
      kind: "lint_audit",
      status: "running",
      goal: "给知识库做一次体检",
      budget: JSON.stringify({ maxSteps: 12 }),
      output: JSON.stringify({ stats: { steps: 3, tokens: 100, ms: 900 } }),
      error: null,
      supersededByTaskId: null,
      createdAt: new Date(1_000),
    },
    {
      id: "t2",
      kind: "custom",
      status: "awaiting_review",
      goal: "整理本周笔记",
      budget: null,
      output: JSON.stringify({ summary: "整理完成", proposals: 2 }),
      error: null,
      supersededByTaskId: null,
      createdAt: new Date(2_000),
    },
  ],
  recent: [
    {
      id: "t3",
      kind: "daily_brief",
      status: "done",
      goal: "今日简报",
      budget: null,
      output: JSON.stringify({ summary: "简报已处理" }),
      error: null,
      supersededByTaskId: null,
      createdAt: new Date(3_000),
    },
  ],
  inFlightCount: 1,
  truncated: { active: false, recent: true },
};

describe("对话来源提取（纯函数）", () => {
  it("拆分附带的文本文件并保留用户正文", () => {
    const content = appendFilesToMessage("看附件", [
      { name: "notes.md", size: 10, content: "# 标题\n正文" },
      { name: "data.json", size: 8, content: '{"a":1}' },
    ]);
    const { prose, files } = splitAttachedFiles(content);
    expect(prose).toBe("看附件");
    expect(files).toEqual([
      { name: "notes.md", content: "# 标题\n正文" },
      { name: "data.json", content: '{"a":1}' },
    ]);
  });

  it("汇总用户消息里的图片 / 文件 / 链接，忽略 AI 消息与文件内 URL", () => {
    const messages: ChatMessage[] = [
      userMessage({
        id: "m1",
        content: "看看 https://example.com/a?b=1。重复 https://example.com/a?b=1",
        createdAt: 100,
        images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64,AAA" }],
      }),
      {
        id: "m2",
        role: "assistant",
        content: "参考 https://assistant.example/x",
        createdAt: 101,
        images: [{ mimeType: "image/png", dataUrl: "data:image/png;base64,BBB" }],
      },
      userMessage({
        id: "m3",
        content: appendFilesToMessage("参考 [链接](https://docs.example.com/path)。", [
          { name: "notes.md", size: 5, content: "https://inside-file.example/nope" },
        ]),
        createdAt: 102,
      }),
      userMessage({
        id: "m4",
        content:
          "示例 `https://inline.example/code`\n```\nhttps://fence.example/code\n```\n真的 https://real.example/x).",
        createdAt: 103,
      }),
    ];

    const sources = extractConversationSources(messages);
    const images = sources.filter((item) => item.kind === "image");
    const files = sources.filter((item) => item.kind === "file");
    const links = sources.filter((item) => item.kind === "link");

    expect(images).toHaveLength(1);
    expect(images[0]).toMatchObject({ messageId: "m1", mimeType: "image/png" });
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ name: "notes.md", messageId: "m3" });
    expect(links.map((item) => item.url)).toEqual([
      "https://example.com/a?b=1",
      "https://docs.example.com/path",
      "https://real.example/x",
    ]);
    expect(links[0]).toMatchObject({ host: "example.com" });
  });

  it("没有用户来源时返回空列表", () => {
    expect(extractConversationSources([])).toEqual([]);
    expect(
      extractConversationSources([
        {
          id: "a1",
          role: "assistant",
          content: "https://assistant.example/only",
          createdAt: 1,
        },
      ]),
    ).toEqual([]);
  });
});

describe("任务台卡片共享映射", () => {
  it("复用 parseBudget / 统计 / 提案计数 / 交付文档，不丢截断标记", () => {
    const cards = buildTaskBoardCards(baseBoard, {
      pendingCountByTask: new Map([["t2", 1]]),
      deliverableByTask: new Map([["t3", "doc-9"]]),
    });

    expect(cards.active[0]).toMatchObject({
      id: "t1",
      kindLabel: "文档体检",
      steps: 3,
      stepLimit: 12,
      tokens: 100,
      ms: 900,
      pendingProposals: 0,
      deliverableDocId: null,
      createdAt: 1_000,
    });
    expect(cards.active[1]).toMatchObject({
      id: "t2",
      status: "awaiting_review",
      summary: "整理完成",
      proposals: 2,
      pendingProposals: 1,
    });
    expect(cards.recent[0]).toMatchObject({
      id: "t3",
      deliverableDocId: "doc-9",
      createdAt: 3_000,
    });
    expect(cards.inFlightCount).toBe(1);
    expect(cards.truncated).toEqual({ active: false, recent: true });
  });

  it("自动入库的报告（output.deliverableDocId）不依赖已签收提案也能成为任务产出", () => {
    const cards = buildTaskBoardCards({
      active: [],
      recent: [
        {
          id: "t5",
          kind: "lint_audit",
          status: "done",
          goal: "体检",
          budget: null,
          output: JSON.stringify({
            summary: "部分完成：报告已入库",
            stats: { steps: 3, tokens: 77936, ms: 2000 },
            deliverableDocId: "doc-report",
          }),
          error: null,
          supersededByTaskId: null,
          createdAt: new Date(5_000),
        },
      ],
      inFlightCount: 0,
      truncated: { active: false, recent: false },
    });
    expect(cards.recent[0]).toMatchObject({
      id: "t5",
      status: "done",
      deliverableDocId: "doc-report",
    });
  });

  it("损坏的 output / 缺失附加信息降级为空值，不抛错", () => {
    const cards = buildTaskBoardCards({
      active: [
        {
          id: "t4",
          kind: "unknown_kind",
          status: "done",
          goal: "历史任务",
          budget: "not-json",
          output: "not-json",
          error: null,
          supersededByTaskId: null,
          createdAt: new Date(4_000),
        },
      ],
      recent: [],
      inFlightCount: 0,
      truncated: { active: false, recent: false },
    });
    expect(cards.active[0]).toMatchObject({
      id: "t4",
      kindLabel: "unknown_kind",
      summary: null,
      proposals: 0,
      steps: 0,
      pendingProposals: 0,
      deliverableDocId: null,
    });
    expect(cards.active[0].stepLimit).toBeGreaterThan(0);
  });

  it("被重跑取代的旧任务保留取代标记，交给界面显示「已重试」", () => {
    const cards = buildTaskBoardCards({
      active: [],
      recent: [
        {
          id: "old-failed",
          kind: "wiki_organize",
          status: "failed",
          goal: "整理索引结构",
          budget: null,
          output: "{}",
          error: "kind_not_implemented",
          supersededByTaskId: "new-task",
          createdAt: new Date(5_000),
        },
      ],
      inFlightCount: 0,
      truncated: { active: false, recent: false },
    });
    expect(cards.recent[0]).toMatchObject({
      id: "old-failed",
      status: "failed",
      supersededByTaskId: "new-task",
    });
  });
});

describe("对话右栏上下文面板守卫", () => {
  const panel = readFileSync("src/components/chat/ChatContextPanel.tsx", "utf8");
  const outputsPanel = readFileSync("src/components/chat/ChatOutputsPanel.tsx", "utf8");
  const sidebar = readFileSync("src/components/chat/DocSidebarContent.tsx", "utf8");
  const tabConfig = readFileSync("src/components/chat/doc-sidebar-tabs.ts", "utf8");
  const dock = readFileSync("src/components/chat/ChatSidebarDock.tsx", "utf8");
  const preview = readFileSync("src/components/chat/DocPreviewPane.tsx", "utf8");
  const chatPanel = readFileSync("src/components/chat/ChatPanel.tsx", "utf8");
  const tasksRoute = readFileSync("src/app/api/agent/tasks/route.ts", "utf8");
  const docsRoute = readFileSync("src/app/api/documents/route.ts", "utf8");
  const docList = readFileSync("src/lib/documents/list.ts", "utf8");

  it("任务进度复用任务台读模型与领域状态口径", () => {
    expect(tasksRoute).toContain("export const GET");
    expect(tasksRoute).toContain("loadTaskBoardCards(user.id)");
    expect(panel).toContain("fetchTaskBoard(");
    expect(panel).toContain("taskBoardKey()");
    expect(panel).toContain("isInFlightTaskStatus(");
    expect(panel).toContain("taskStatusMeta(");
    expect(panel).toContain("describeTaskResult(");
    expect(panel).not.toContain("const STATUS_LABELS");
    expect(panel).not.toContain("const TASK_STATUS_");
  });

  it("对话产出复用文档列表读模型，只加来源对话过滤", () => {
    expect(docsRoute).toContain("sourceConversationId");
    expect(docsRoute).toContain("loadDocListPage(");
    expect(docList).toContain("sourceConversationId: scope.sourceConversationId");
    expect(outputsPanel).toContain("fetchConversationOutputs(");
    expect(outputsPanel).toContain("conversationOutputsKey(");
    // 产出迁到独立 Tab 后，上下文面板不再重复取数 / 展示。
    expect(panel).not.toContain("fetchConversationOutputs(");
    expect(panel).not.toContain("当前对话产出");
  });

  it("右栏三 Tab：我的文档 / 产出 / 上下文，产出走内嵌预览", () => {
    expect(tabConfig).toContain("我的文档");
    expect(tabConfig).toContain("产出");
    expect(tabConfig).toContain("上下文");
    expect(sidebar).toContain('role="tablist"');
    expect(sidebar).toContain("DOC_SIDEBAR_TABS");
    expect(sidebar).toContain("ChatContextPanel");
    expect(sidebar).toContain("ChatOutputsPanel");
    expect(sidebar).toContain("DocPreviewPane");
    expect(sidebar).toContain("staleTime: 0");
    expect(preview).toContain("emitDocRefAttach");
  });

  it("折叠态右栏入口改为三 Tab 悬浮 tab，不再用单个固定按键", () => {
    expect(dock).toContain("DOC_SIDEBAR_TABS");
    expect(dock).toContain("openDocSidebar(value)");
    expect(dock).toContain("openMobileDocSidebar(value)");
    expect(chatPanel).toContain("ChatSidebarDock");
    expect(chatPanel).not.toContain("PanelRight");
  });

  it("来源由实时消息派生并同步给右栏；任务 / 文档缓存联动刷新", () => {
    expect(chatPanel).toContain("extractConversationSources(");
    expect(chatPanel).toContain("setConversationSources(");
    expect(chatPanel).toContain('streamStage === "task_dispatched"');
    expect(chatPanel).toContain('streamStage === "wiki_upsert_done"');
    expect(chatPanel).toContain("invalidateDocCaches(");
  });
});
