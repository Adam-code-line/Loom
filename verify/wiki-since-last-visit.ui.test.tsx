// @vitest-environment jsdom
/**
 * 知识库「自你上次来」摘要带（F1 批 3）展示守卫：
 *   - 有摘要才渲染锚点 #since-last-visit；无摘要（首次访问）也静默推进游标；
 *   - 主题页级默认只显示 5 条，其余折叠；文档级默认折叠在 <details> 里；
 *   - 扫描截断时如实显示「至少」。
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

import { WikiSinceLastVisitBand } from "../src/components/wiki/WikiSinceLastVisit";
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

function renderBand(node: ReactNode) {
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

describe("WikiSinceLastVisitBand", () => {
  test("首次访问（无摘要）：不渲染任何内容，但仍调用 POST 建立游标并刷新通知", async () => {
    await act(async () => {
      renderBand(<WikiSinceLastVisitBand summary={null} />);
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

  test("按三级分组渲染：索引可见、主题预览 5 条其余折叠、文档默认折叠", async () => {
    const entries: WikiUpdateEntry[] = [
      entry({ id: "i1", level: "index", kind: "index_created", kindLabel: "新建索引", title: "产品索引" }),
      ...Array.from({ length: 7 }, (_, i) => entry({ id: `t${i}`, createdAt: 900 - i })),
      entry({ id: "d1", level: "doc", kind: "doc_added", kindLabel: "新增文档", title: "规格说明" }),
      entry({ id: "d2", level: "doc", kind: "doc_edited", kindLabel: "更新文档", title: "会议记录" }),
    ];
    const summary = groupSinceLastVisit(entries);

    await act(async () => {
      renderBand(<WikiSinceLastVisitBand summary={summary} />);
    });

    const section = container.querySelector("#since-last-visit");
    expect(section).not.toBeNull();
    expect(section?.textContent).toContain("自你上次来");
    expect(section?.textContent).toContain("10 项更新");
    expect(section?.textContent).toMatch(/索引变动\s*1 项/);
    expect(section?.textContent).toContain("产品索引");
    expect(section?.textContent).toMatch(/主题页更新\s*7 个/);
    expect(section?.textContent).toContain("展开其余 2 条");
    expect(section?.textContent).toContain("文档更新 2 篇");

    // 主题页 7 条：前 5 条直接可见，后 2 条在 <details> 里（DOM 里存在但默认折叠）
    const docDetails = Array.from(section?.querySelectorAll("details") ?? []).find((node) =>
      node.textContent?.includes("文档更新 2 篇"),
    );
    expect(docDetails).toBeTruthy();
    expect(docDetails?.hasAttribute("open")).toBe(false);

    const topicDetails = Array.from(section?.querySelectorAll("details") ?? []).find((node) =>
      node.textContent?.includes("展开其余 2 条"),
    );
    expect(topicDetails).toBeTruthy();
    expect(topicDetails?.querySelectorAll("li")).toHaveLength(2);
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
      renderBand(<WikiSinceLastVisitBand summary={summary} />);
    });
    expect(container.textContent).toContain("至少");
  });
});
