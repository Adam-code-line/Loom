import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  OUTPUT_AUTO_OPEN_STORAGE_KEY,
  OUTPUT_SEEN_LIMIT,
  loadOutputAutoOpenPref,
  loadSeenOutputIds,
  markOutputIdsSeen,
  newOutputRefs,
  parseOutputAutoOpen,
  parseSeenOutputIds,
  saveOutputAutoOpenPref,
  seenOutputStorageKey,
} from "../src/lib/chat/output-reveal";

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length(): number {
    return this.map.size;
  }
  clear(): void {
    this.map.clear();
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
}

describe("对话产出联动纯逻辑", () => {
  it("新产出差集：只返回未出现在已知集合里的文档，保持顺序并去重", () => {
    const known = new Set(["a"]);
    const docs = [
      { id: "b", title: "新报告" },
      { id: "a", title: "旧文档" },
      { id: "b", title: "重复" },
      { id: "c", title: "新简报" },
    ];
    expect(newOutputRefs(known, docs).map((doc) => doc.id)).toEqual(["b", "c"]);
    expect(newOutputRefs(new Set(["a", "b", "c"]), docs)).toEqual([]);
    expect(newOutputRefs(new Set(), [])).toEqual([]);
  });

  it("已提示列表：过滤坏数据 / 超长 id，并按会话隔离", () => {
    expect(parseSeenOutputIds(null)).toEqual([]);
    expect(parseSeenOutputIds("not-json")).toEqual([]);
    expect(parseSeenOutputIds('{"a":1}')).toEqual([]);
    expect(parseSeenOutputIds(JSON.stringify(["ok", "", 3, "x".repeat(65)]))).toEqual(["ok"]);

    const storage = new MemoryStorage();
    markOutputIdsSeen("conv-a", ["d1", "d2"], storage);
    markOutputIdsSeen("conv-a", ["d2", "d3"], storage);
    expect([...loadSeenOutputIds("conv-a", storage)]).toEqual(["d1", "d2", "d3"]);
    expect([...loadSeenOutputIds("conv-b", storage)]).toEqual([]);
    expect(storage.getItem(seenOutputStorageKey("conv-a"))).toContain("d3");
  });

  it("已提示列表封顶，超出只保留最近一批", () => {
    const storage = new MemoryStorage();
    const ids = Array.from({ length: OUTPUT_SEEN_LIMIT + 12 }, (_, i) => `doc-${i}`);
    markOutputIdsSeen("conv", ids, storage);
    const seen = loadSeenOutputIds("conv", storage);
    expect(seen.size).toBe(OUTPUT_SEEN_LIMIT);
    expect(seen.has("doc-0")).toBe(false);
    expect(seen.has(`doc-${OUTPUT_SEEN_LIMIT + 11}`)).toBe(true);
  });

  it("自动打开偏好：默认开启，仅显式存 0 才关闭", () => {
    expect(parseOutputAutoOpen(null)).toBe(true);
    expect(parseOutputAutoOpen("1")).toBe(true);
    expect(parseOutputAutoOpen("0")).toBe(false);

    const storage = new MemoryStorage();
    expect(loadOutputAutoOpenPref(storage)).toBe(true);
    saveOutputAutoOpenPref(false, storage);
    expect(storage.getItem(OUTPUT_AUTO_OPEN_STORAGE_KEY)).toBe("0");
    expect(loadOutputAutoOpenPref(storage)).toBe(false);
    saveOutputAutoOpenPref(true, storage);
    expect(loadOutputAutoOpenPref(storage)).toBe(true);
  });

  it("存储不可用（null）时降级：不抛错、默认开启、已提示为空", () => {
    expect(loadOutputAutoOpenPref(null)).toBe(true);
    expect(loadSeenOutputIds("conv", null).size).toBe(0);
    expect(() => markOutputIdsSeen("conv", ["d1"], null)).not.toThrow();
    expect(() => saveOutputAutoOpenPref(false, null)).not.toThrow();
  });
});

describe("对话产出右栏联动守卫", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  const finalize = read("src/lib/agent/finalize.ts");
  const review = read("src/lib/agent/review.ts");
  const workspace = read("src/components/chat/ChatWorkspace.tsx");
  const taskCard = read("src/components/chat/ChatTaskCard.tsx");
  const panel = read("src/components/chat/ChatOutputsPanel.tsx");
  const dock = read("src/components/chat/ChatSidebarDock.tsx");
  const observability = read("src/lib/observability.ts");

  it("任务交付物 / 签收新建文档都归属发起会话（sourceConversationId 单一口径）", () => {
    expect(finalize).toContain("sourceConversationId?: string | null");
    expect(finalize).toContain("sourceConversationId: input.sourceConversationId ?? undefined");
    expect(finalize).toContain("conversationId: true");
    expect(review).toContain("sourceConversationId: sourceTask?.conversationId ?? null");
  });

  it("自动弹出：统一收口、按会话去重、桌面展开不回写偏好、窄屏只提示", () => {
    expect(workspace).toContain("revealOutput");
    expect(workspace).toContain("newOutputRefs(");
    expect(workspace).toContain("loadSeenOutputIds(");
    expect(workspace).toContain("markOutputIdsSeen(");
    expect(workspace).toContain("setDocSidebarOpen(true)");
    expect(workspace).not.toContain("openDocSidebar()");
    expect(workspace).toContain('outcome: "opened"');
    expect(workspace).toContain('outcome: "toast"');
    expect(workspace).toContain('outcome: "disabled"');
    expect(workspace).toContain("useMediaQuery(");
    expect(workspace).toContain("action: { label: \"查看\"");
    expect(workspace).toContain("conversationOutputsKey(");
    expect(workspace).toContain("fetchConversationOutputs(");
  });

  it("任务卡只在运行中 → 终态且交付文档时触发，签收后失效文档缓存", () => {
    expect(taskCard).toContain("useOptionalChatWorkspace");
    expect(taskCard).toContain('source: "task_deliverable"');
    expect(taskCard).toContain("isInFlightTaskStatus(previous)");
    expect(taskCard).toContain("invalidateDocCaches(queryClient)");
  });

  it("右栏三 Tab 与红点 / 产出列表「新」点与事件名齐全", () => {
    expect(panel).toContain("newOutputIds");
    expect(panel).toContain("新产出");
    expect(panel).toContain('role="switch"');
    expect(dock).toContain("hasNewOutput");
    expect(observability).toContain('"chat.output_reveal"');
  });
});

describe("待签收提案进右栏守卫（2026-12-25）", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  const convRoute = read("src/app/api/conversations/[id]/proposals/route.ts");
  const server = read("src/lib/agent/proposal-views.server.ts");
  const panel = read("src/components/chat/ChatOutputsPanel.tsx");
  const pane = read("src/components/chat/ProposalPreviewPane.tsx");
  const workspace = read("src/components/chat/ChatWorkspace.tsx");
  const review = read("src/components/tasks/ProposalReview.tsx");
  const preview = read("src/components/chat/DocPreviewPane.tsx");
  const docRoute = read("src/app/api/documents/[id]/route.ts");
  const client = read("src/lib/agent/proposal-client.ts");
  const tasksQuery = read("src/lib/queries/tasks.ts");

  it("会话待签收提案：单独接口 + 共享视图装配（不另写一套可见性口径）", () => {
    expect(convRoute).toContain("loadPendingProposalViewsForConversation");
    expect(server).toContain("loadPendingProposalViewsForConversation");
    expect(server).toContain("assemblePendingViews(");
    expect(server).toContain("collectProposalDocIds(");
    expect(tasksQuery).toContain("conversationProposalsKey(");
    expect(tasksQuery).toContain("fetchConversationProposals(");
    expect(tasksQuery).toContain('queryKey: ["agent", "conversation"]');
  });

  it("产出 Tab 有「待签收」分组，点开走提案预览面（读全文 + 编辑后签收）", () => {
    expect(panel).toContain("待签收提案");
    expect(panel).toContain("isDocProposal");
    expect(panel).toContain("ProposalPreviewPane");
    expect(panel).toContain("fetchConversationProposals(");
    expect(pane).toContain("acceptProposal(");
    expect(pane).toContain("rejectProposal(");
    expect(pane).toContain("Markdown");
  });

  it("对话里提案卡改为在右栏打开，签收调用收敛到 proposal-client", () => {
    expect(review).toContain("useOptionalChatWorkspace");
    expect(review).toContain("openProposal(");
    expect(review).toContain("acceptProposal(");
    expect(review).not.toContain("/api/agent/proposals/");
    expect(client).toContain("/api/agent/proposals/${id}/accept");
    expect(client).toContain("/api/agent/proposals/${id}/reject");
  });

  it("右栏文档源码编辑复用文档页保存语义，有效角色随详情下发", () => {
    expect(preview).toContain("useDocumentEditor");
    expect(preview).toContain("MarkdownSourceEditor");
    expect(preview).toContain("canEditDoc");
    expect(docRoute).toContain("effectiveDocRole(");
  });

  it("新待签收提案跟随「自动打开」开关弹出，与文档产出共用事件名", () => {
    expect(workspace).toContain("conversationProposalsKey(");
    expect(workspace).toContain("fetchConversationProposals(");
    expect(workspace).toContain("openProposal");
    expect(workspace).toContain('source: "proposal"');
  });
});

describe("改动记录进右栏守卫（2026-12-26）", () => {
  const read = (path: string) => readFileSync(path, "utf8");
  const panel = read("src/components/chat/ChatOutputsPanel.tsx");
  const changePane = read("src/components/chat/ChangePreviewPane.tsx");
  const proposalPane = read("src/components/chat/ProposalPreviewPane.tsx");
  const diffView = read("src/components/docs/DocDiffView.tsx");
  const review = read("src/components/tasks/ProposalReview.tsx");
  const tabs = read("src/components/chat/doc-sidebar-tabs.ts");
  const content = read("src/components/chat/DocSidebarContent.tsx");

  it("产出 Tab 增加「本次改动」分组，与新建产出按 docId 去重", () => {
    expect(panel).toContain("本次改动");
    expect(panel).toContain("fetchConversationChanges(");
    expect(panel).toContain("standaloneChanges");
    expect(panel).toContain("ChangePreviewPane");
    expect(panel).toContain("diffBadgeText(");
  });

  it("改动预览是只读 diff 快照，可切全文", () => {
    expect(changePane).toContain("DocDiffView");
    expect(changePane).toContain("签收时的改动快照");
    expect(changePane).toContain('label: "全文"');
    expect(changePane).not.toContain("acceptProposal");
  });

  it("待签收整篇改写默认 diff，可切全文（编辑态仍为全文）", () => {
    expect(proposalPane).toContain("DocDiffView");
    expect(proposalPane).toContain("useState(hasDiff)");
    expect(proposalPane).toContain('label: "全文"');
  });

  it("任务台与右栏共用同一份 diff 渲染（B5）", () => {
    expect(diffView).toContain("export function DocDiffView");
    expect(review).toContain("DocDiffView");
    expect(proposalPane).toContain("DocDiffView");
  });

  it("右栏视图状态含改动选中，且与文档 / 提案预览互斥", () => {
    expect(tabs).toContain("outputChangeId");
    expect(content).toContain("onSelectChange={view.onOutputChangeChange}");
  });
});
