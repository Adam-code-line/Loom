// @vitest-environment jsdom
/**
 * 知识库统一更新面板的「自你上次来」摘要行（F1 批 3 / 批 5 收口）展示守卫：
 *   - 有摘要才渲染锚点 #since-last-visit 与计数文案；无摘要（首次访问）不渲染内容，
 *     但仍静默推进游标并刷新通知缓存；
 *   - 文案复用 describeWikiUpdateCounts；扫描截断时如实显示「至少」。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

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

import { WikiSinceLastVisitTracker } from "../src/components/wiki/WikiSinceLastVisit";
import { groupSinceLastVisit, type WikiUpdateEntry } from "../src/lib/wiki/updates-pure";

function entry(overrides: Partial<WikiUpdateEntry> & { id: string }): WikiUpdateEntry {
  return {
    level: "topic",
    kind: "topic_compiled",
    kindLabel: "编译更新",
    documentId: `doc_${overrides.id}`,
    title: `条目 ${overrides.id}`,
    topicId: null,
    topicTitle: null,
    sectionId: null,
    sectionTitle: null,
    categoryKey: "folder:p",
    categoryName: "产品",
    detail: {},
    summary: "结论 有改动",
    actorId: null,
    createdAt: 1000,
    available: true,
    sourceStale: false,
    ...overrides,
  };
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;
let queryClient: QueryClient;
let invalidateSpy: ReturnType<typeof vi.spyOn>;

function renderTracker(node: ReactNode) {
  return root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ({ ok: true }));
  vi.stubGlobal("fetch", fetchMock);
  queryClient = new QueryClient();
  invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

describe("WikiSinceLastVisitTracker", () => {
  test("首次访问（无摘要）：不渲染任何内容，但仍调用 POST 建立游标并刷新通知", async () => {
    await act(async () => {
      renderTracker(<WikiSinceLastVisitTracker summary={null} />);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(container.innerHTML).toBe("");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/wiki/updates/seen",
      expect.objectContaining({ method: "POST", keepalive: true }),
    );
    expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["notifications"] });
  });

  test("有摘要：渲染锚点 #since-last-visit 与复用计数口径的一行摘要", async () => {
    const entries: WikiUpdateEntry[] = [
      entry({ id: "i1", level: "index", kind: "index_created", kindLabel: "新建索引", title: "产品索引" }),
      ...Array.from({ length: 7 }, (_, i) => entry({ id: `t${i}`, createdAt: 900 - i })),
      entry({ id: "d1", level: "doc", kind: "doc_added", kindLabel: "新增文档", title: "规格说明" }),
      entry({ id: "d2", level: "doc", kind: "doc_edited", kindLabel: "更新文档", title: "会议记录" }),
    ];
    const summary = groupSinceLastVisit(entries);

    await act(async () => {
      renderTracker(<WikiSinceLastVisitTracker summary={summary} />);
    });

    const strip = container.querySelector("#since-last-visit");
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("自你上次来");
    expect(strip?.textContent).toContain("1 项索引变动、7 个主题页更新、2 篇文档更新");
    expect(strip?.textContent).toContain("最近");
    // 摘要行本身不再重复展开三层列表（明细统一在面板下方的分组里）
    expect(strip?.querySelector("details")).toBeNull();
  });

  test("扫描截断时计数带「至少」", async () => {
    const summary = {
      ...groupSinceLastVisit([entry({ id: "t1" })]),
      truncated: true,
      counts: {
        ...groupSinceLastVisit([entry({ id: "t1" })]).counts,
        truncated: true,
      },
    };
    await act(async () => {
      renderTracker(<WikiSinceLastVisitTracker summary={summary} />);
    });
    expect(container.textContent).toContain("至少");
  });
});
