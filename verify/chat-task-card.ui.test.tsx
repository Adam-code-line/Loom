// @vitest-environment jsdom
/**
 * 对话内任务工作卡（任务对话收敛方案 P2）。
 *
 * 锁用户可见的三件事：
 *   1. 排队中可取消，取消后有终态回显；
 *   2. 运行中展示步骤时间线（来自 status.events），不拉提案；
 *   3. 待签收时内嵌提案审阅（复用 ProposalReviewList），签收后按 onChanged 重取状态与提案。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: () => {} }),
}));

vi.mock("next/link", async () => {
  const React = await import("react");
  return {
    default: ({
      children,
      href,
      ...props
    }: {
      children: React.ReactNode;
      href: string;
    }) => React.createElement("a", { href, ...props }, children),
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: vi.fn(),
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
  },
}));

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";

import { ChatTaskCard } from "../src/components/chat/ChatTaskCard";
import type { PendingProposalView } from "../src/components/tasks/ProposalReview";

const TASK = {
  id: "t1",
  kind: "inbox_triage",
  label: "收件箱整理",
  goal: "整理收件箱里的草稿",
};

const liveTask = (overrides: Record<string, unknown> = {}) => ({
  id: "t1",
  kind: "inbox_triage",
  goal: "整理收件箱里的草稿",
  status: "queued",
  error: null,
  summary: null,
  deliverableDocId: null,
  partialReason: null,
  supersededByTaskId: null,
  createdAt: 1,
  updatedAt: 2,
  finishedAt: null,
  proposals: { total: 0, pending: 0 },
  events: [],
  ...overrides,
});

const PROPOSAL: PendingProposalView = {
  id: "p1",
  kind: "tag_suggestions",
  rationale: "给草稿补上主题标签",
  timeLabel: "刚刚",
  taskId: "t1",
  taskLabel: "收件箱整理",
  taskGoal: "整理收件箱里的草稿",
  lowRisk: true,
  docTitle: "一篇草稿",
  tags: { add: ["收件箱"], remove: [] },
};

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;
let fetchMock: ReturnType<typeof vi.fn>;

async function flush() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
}

function jsonResponse(body: unknown, ok = true) {
  return Promise.resolve({
    ok,
    status: ok ? 200 : 500,
    json: () => Promise.resolve(body),
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
    true;
  if (!window.matchMedia) {
    window.matchMedia = ((query: string) => ({
      matches: true,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    })) as typeof window.matchMedia;
  }
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  queryClient.clear();
  container.remove();
  vi.unstubAllGlobals();
});

describe("对话任务工作卡", () => {
  test("排队中可取消，取消后回显终态", async () => {
    let canceled = false;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/agent/tasks/t1/status") {
        return jsonResponse({
          task: liveTask(canceled ? { status: "canceled" } : { status: "queued" }),
        });
      }
      if (url === "/api/agent/tasks/t1/cancel" && init?.method === "POST") {
        canceled = true;
        return jsonResponse({ ok: true });
      }
      return jsonResponse({}, false);
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatTaskCard task={TASK} />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(container.textContent).toContain("已派发「收件箱整理」");
    const cancelButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "取消",
    );
    expect(cancelButton).toBeDefined();

    await act(async () => {
      cancelButton!.click();
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent/tasks/t1/cancel",
      expect.objectContaining({ method: "POST" }),
    );
    expect(toast.success).toHaveBeenCalledWith("已取消排队中的任务");
    expect(container.textContent).toContain("已取消。");
    // 排队中不会去拉提案。
    expect(fetchMock).not.toHaveBeenCalledWith(
      "/api/agent/tasks/t1/proposals",
      expect.anything(),
    );
  });

  test("待签收时展示步骤时间线并内嵌提案，可直接签收", async () => {
    let accepted = false;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/agent/tasks/t1/status") {
        if (!accepted) {
          return jsonResponse({
            task: liveTask({
              status: "awaiting_review",
              summary: "整理了 2 篇草稿，产出 1 条标签建议",
              proposals: { total: 1, pending: 1 },
              events: [
                { ordinal: 1, type: "step", summary: "第 1 步 · 翻阅文档清单" },
                { ordinal: 2, type: "step", summary: "第 2 步 · 整理标签建议" },
                { ordinal: 3, type: "finish", summary: "整理完成，等待签收" },
              ],
            }),
          });
        }
        return jsonResponse({
          task: liveTask({
            status: "done",
            summary: "整理了 2 篇草稿，产出 1 条标签建议",
            proposals: { total: 1, pending: 0 },
            events: [
              { ordinal: 1, type: "step", summary: "第 1 步 · 翻阅文档清单" },
              { ordinal: 2, type: "step", summary: "第 2 步 · 整理标签建议" },
              { ordinal: 3, type: "finish", summary: "整理完成，等待签收" },
            ],
          }),
        });
      }
      if (url === "/api/agent/tasks/t1/proposals") {
        return jsonResponse({ proposals: accepted ? [] : [PROPOSAL] });
      }
      if (url === "/api/agent/proposals/p1/accept" && init?.method === "POST") {
        accepted = true;
        return jsonResponse({ ok: true, status: "accepted" });
      }
      return jsonResponse({}, false);
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatTaskCard task={TASK} />
        </QueryClientProvider>,
      );
    });
    await flush();

    // 时间线 + 摘要 + 内嵌提案
    expect(container.textContent).toContain("第 1 步 · 翻阅文档清单");
    expect(container.textContent).toContain("整理完成，等待签收");
    expect(container.textContent).toContain("整理了 2 篇草稿，产出 1 条标签建议");
    expect(container.textContent).toContain("待签收提案 · 1 条");
    expect(container.textContent).toContain("给草稿补上主题标签");

    const acceptButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "接受",
    );
    expect(acceptButton).toBeDefined();

    await act(async () => {
      acceptButton!.click();
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent/proposals/p1/accept",
      expect.objectContaining({ method: "POST" }),
    );
    expect(toast.success).toHaveBeenCalledWith("提案已签收");
    // 签收后按 onChanged 重取了提案与状态：列表清空，任务归档。
    expect(container.textContent).not.toContain("待签收提案 · 1 条");
    expect(container.textContent).toContain("完成");
  });

  test("签收后立刻收掉提案区，不等任务状态接口回到 pending=0", async () => {
    // 用户反馈：签收后任务卡向上收回，但中间会卡一段「半截提案区」，
    // 然后才变成已完成。根因是提案列表与任务状态是两个请求：列表先空、
    // 状态后到（其间 status.proposals.pending 仍是旧值），而区块可见性只认状态。
    let accepted = false;
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/agent/tasks/t1/status") {
        // 状态接口故意一直返回旧值（待签收 · 1 条），模拟状态请求后到。
        return jsonResponse({
          task: liveTask({
            status: "awaiting_review",
            proposals: { total: 1, pending: 1 },
            events: [{ ordinal: 1, type: "step", summary: "第 1 步 · 翻阅文档清单" }],
          }),
        });
      }
      if (url === "/api/agent/tasks/t1/proposals") {
        return jsonResponse({ proposals: accepted ? [] : [PROPOSAL] });
      }
      if (url === "/api/agent/proposals/p1/accept" && init?.method === "POST") {
        accepted = true;
        return jsonResponse({ ok: true, status: "accepted" });
      }
      return jsonResponse({}, false);
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatTaskCard task={TASK} />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(container.textContent).toContain("待签收提案 · 1 条");

    const acceptButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "接受",
    );
    expect(acceptButton).toBeDefined();

    await act(async () => {
      acceptButton!.click();
    });
    await flush();

    // 列表已删掉该提案 → 区块立刻整块收掉，不留"待签收提案 · N 条"的空壳。
    expect(container.textContent).not.toContain("待签收提案");
    expect(container.textContent).not.toContain("签收前不会改动文档");
    expect(container.textContent).not.toContain("给草稿补上主题标签");
  });

  test("已被重跑取代的旧任务：卡片跟随到新任务，不再保留旧失败状态", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/agent/tasks/t1/status") {
        return jsonResponse({
          task: liveTask({
            status: "failed",
            error: "budget_tokens",
            supersededByTaskId: "t2",
            events: [{ ordinal: 4, type: "finish", summary: "失败：budget_tokens" }],
          }),
        });
      }
      if (url === "/api/agent/tasks/t2/status") {
        return jsonResponse({
          task: liveTask({
            id: "t2",
            status: "queued",
            events: [{ ordinal: 1, type: "step", summary: "第 1 步 · 翻阅文档清单" }],
          }),
        });
      }
      return jsonResponse({}, false);
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatTaskCard task={TASK} />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent/tasks/t2/status",
      expect.anything(),
    );
    expect(container.textContent).toContain("第 1 步 · 翻阅文档清单");
    expect(container.textContent).not.toContain("budget_tokens");
    expect(container.textContent).not.toContain("查看历史");
    expect(
      Array.from(container.querySelectorAll("a")).some(
        (a) => a.getAttribute("href") === "/tasks/t2",
      ),
    ).toBe(true);
  });

  test("固定报告已入库的任务显示完成并给出报告入口", async () => {
    fetchMock.mockImplementation((url: string) => {
      if (url === "/api/agent/tasks/t1/status") {
        return jsonResponse({
          task: liveTask({
            kind: "lint_audit",
            status: "done",
            summary: "部分完成：体检报告已入库",
            deliverableDocId: "doc-report",
            partialReason: "budget_tokens",
          }),
        });
      }
      return jsonResponse({}, false);
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatTaskCard task={{ ...TASK, kind: "lint_audit", label: "文档体检" }} />
        </QueryClientProvider>,
      );
    });
    await flush();

    expect(container.textContent).toContain("已完成");
    expect(
      Array.from(container.querySelectorAll("span")).some(
        (span) => span.textContent?.trim() === "部分完成",
      ),
    ).toBe(true);
    expect(container.textContent).toContain("部分完成：体检报告已入库");
    expect(container.textContent).toContain("查看报告");
    expect(
      Array.from(container.querySelectorAll("a")).some(
        (a) => a.getAttribute("href") === "/docs/doc-report",
      ),
    ).toBe(true);
  });

  test("点击重新派发后卡片立即重置为新任务状态", async () => {
    fetchMock.mockImplementation((url: string, init?: RequestInit) => {
      if (url === "/api/agent/tasks/t1/status") {
        return jsonResponse({
          task: liveTask({
            status: "failed",
            error: "budget_tokens",
            events: [{ ordinal: 4, type: "finish", summary: "失败：budget_tokens" }],
          }),
        });
      }
      if (url === "/api/agent/tasks/t1/rerun" && init?.method === "POST") {
        return jsonResponse({ taskId: "t2", kind: "inbox_triage" });
      }
      if (url === "/api/agent/tasks/t2/status") {
        return jsonResponse({ task: liveTask({ id: "t2", status: "queued" }) });
      }
      return jsonResponse({}, false);
    });

    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <ChatTaskCard task={TASK} />
        </QueryClientProvider>,
      );
    });
    await flush();

    const rerunButton = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "重新派发",
    );
    expect(rerunButton).toBeDefined();

    await act(async () => {
      rerunButton!.click();
    });
    await flush();

    expect(fetchMock).toHaveBeenCalledWith(
      "/api/agent/tasks/t1/rerun",
      expect.objectContaining({ method: "POST" }),
    );
    expect(toast.success).toHaveBeenCalledWith("已重新派发任务");
    expect(container.textContent).not.toContain("budget_tokens");
    expect(container.textContent).not.toContain("重新派发");
    expect(
      Array.from(container.querySelectorAll("a")).some(
        (a) => a.getAttribute("href") === "/tasks/t2",
      ),
    ).toBe(true);
  });
});
