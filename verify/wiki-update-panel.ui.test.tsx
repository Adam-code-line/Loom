// @vitest-environment jsdom
/**
 * 知识库首页统一更新面板（`WikiUpdatePanel`，2026-12-15 收口）展示守卫：
 *   - 索引变动（多条折叠）、主题页更新、来源文档更新（默认折叠）与未归档底栏都在同一张卡；
 *   - 「最近更新」标题在卡外（与其他分区一致）；卡片不硬撑空白高度（滚动条由中栏撑满视口保证）；
 *   - 「自你上次来」摘要中的条目在对应行标「新」；
 *   - 只有未归档时卡片照常渲染（无「最近更新」标题）；全空时不渲染；
 *   - 锚点 #since-last-visit / #wiki-unfiled 保留（铃铛与旧链接可达）。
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

import { WikiUpdatePanel } from "../src/components/wiki/WikiUpdatePanel";
import type { UnfiledDoc } from "../src/lib/wiki/topics";
import {
  groupSinceLastVisit,
  type WikiUpdateEntry,
} from "../src/lib/wiki/updates-pure";
import { toRecentUpdateItem, topicStatusMapOf } from "../src/lib/wiki/updates-view";
import type { WikiRecentUpdate } from "../src/lib/wiki/navigation";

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

function unfiledDoc(id: string, title: string): UnfiledDoc {
  return {
    id,
    title,
    summary: `${title} 摘要`,
    folderId: null,
    tags: [],
    updatedAt: 900,
  };
}

let container: HTMLDivElement;
let root: Root;
let queryClient: QueryClient;

function renderPanel(node: ReactNode) {
  return root.render(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  queryClient = new QueryClient();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true })),
  );
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

describe("WikiUpdatePanel", () => {
  test("一张卡收拢索引变动 / 主题页 / 文档折叠 / 未归档，且摘要内条目标「新」", async () => {
    const indexEntries = [
      entry({
        id: "i1",
        level: "index",
        kind: "topic_placed",
        kindLabel: "主题归位",
        title: "上下文系统",
        summary: "归入《技术》",
        createdAt: 300,
      }),
      entry({
        id: "i2",
        level: "index",
        kind: "index_edited",
        kindLabel: "索引更新",
        title: "技术",
        summary: "正文已更新",
        createdAt: 250,
      }),
    ];
    const topicEntries = [
      entry({ id: "t1", title: "前端", createdAt: 500, summary: "新增 1 篇来源" }),
      entry({ id: "t2", title: "上下文系统", createdAt: 200 }),
    ];
    const docEntries = [
      entry({
        id: "d1",
        level: "doc",
        kind: "doc_added",
        kindLabel: "新增文档",
        title: "规格说明",
        createdAt: 400,
      }),
    ];
    const statuses = topicStatusMapOf([
      { id: "doc_t1", status: "ok" },
      { id: "doc_t2", status: "stale" },
    ]);
    const updates: WikiRecentUpdate[] = topicEntries.map((item) =>
      toRecentUpdateItem(item, statuses),
    );
    const summary = groupSinceLastVisit([indexEntries[0], topicEntries[0], docEntries[0]]);
    const unfiled = [unfiledDoc("u1", "通知中心与任务台轻量化_plan")];

    await act(async () => {
      renderPanel(
        <WikiUpdatePanel
          updates={updates}
          indexEntries={indexEntries}
          indexTotal={2}
          docUpdates={docEntries}
          docTotal={1}
          allUpdatesHref="/docs/wiki/updates"
          sinceLastVisit={summary}
          unfiledDocs={unfiled}
          unfiledTotal={8}
        />,
      );
    });

    const card = container.querySelector("#wiki-updates");
    expect(card).not.toBeNull();
    // 标题提到卡外（与「精选主题」「分区目录」同款），「全部更新」链接随标题；卡片本身给最小高度
    const heading = container.querySelector("h2");
    expect(heading?.textContent).toContain("最近更新");
    expect(heading?.textContent).toContain("按更新时间倒序");
    const section = heading?.closest("section");
    expect(section).toBe(card?.parentElement);
    expect(section?.firstElementChild).toBe(heading?.parentElement);
    expect(container.querySelector('a[href="/docs/wiki/updates"]')).not.toBeNull();
    expect(card?.querySelector('a[href="/docs/wiki/updates"]')).toBeNull();
    // 卡片按内容自适应，不再硬撑最小高度（滚动条由 WikiHome 中栏撑满视口保证）
    expect(card?.className).not.toContain("min-h-");

    const text = card?.textContent ?? "";
    expect(text).not.toContain("最近更新");
    expect(text).toContain("索引有变动 2 项：上下文系统 · 主题归位 · 归入《技术》");
    expect(text).toContain("前端");
    expect(text).toContain("上下文系统");
    expect(text).toContain("来源文档更新 1 条");
    expect(text).toContain("未归档 8");
    expect(text).toContain("通知中心与任务台轻量化_plan");

    // 索引变动与来源文档更新默认折叠
    const details = Array.from(card?.querySelectorAll("details") ?? []);
    const indexDetails = details.find((node) => node.textContent?.includes("索引有变动 2 项"));
    const docDetails = details.find((node) => node.textContent?.includes("来源文档更新 1 条"));
    expect(indexDetails?.hasAttribute("open")).toBe(false);
    expect(docDetails?.hasAttribute("open")).toBe(false);
    expect(docDetails?.textContent).toContain("规格说明");

    // 索引摘要行、主题行「前端」、文档折叠头都有「新」标记；未在摘要内的「上下文系统」主题行没有
    expect(indexDetails?.querySelector("summary [data-wiki-new]")).not.toBeNull();
    const topicRow = Array.from(card?.querySelectorAll("ol li") ?? []).find((li) =>
      li.textContent?.includes("前端"),
    );
    expect(topicRow?.querySelector("[data-wiki-new]")).not.toBeNull();
    const oldTopicRow = Array.from(card?.querySelectorAll("ol li") ?? []).find((li) =>
      li.textContent?.includes("上下文系统"),
    );
    expect(oldTopicRow?.querySelector("[data-wiki-new]")).toBeNull();
    expect(docDetails?.querySelector("summary [data-wiki-new]")).not.toBeNull();

    // 未归档是同一张卡内的底栏（不是独立卡片）；旧锚点 #wiki-unfiled 保留
    const unfiledSection = card?.querySelector("#wiki-unfiled");
    expect(unfiledSection).not.toBeNull();
    expect(unfiledSection?.textContent).toContain("去全部文档");
  });

  test("trackWikiSeen 时在同一张卡内渲染「自你上次来」摘要行（#since-last-visit）", async () => {
    const topic = entry({ id: "t1", title: "前端" });
    const summary = groupSinceLastVisit([topic]);
    await act(async () => {
      renderPanel(
        <WikiUpdatePanel
          updates={[toRecentUpdateItem(topic)]}
          sinceLastVisit={summary}
          trackWikiSeen
          allUpdatesHref="/docs/wiki/updates"
        />,
      );
    });
    const card = container.querySelector("#wiki-updates");
    const strip = card?.querySelector("#since-last-visit");
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain("自你上次来");
    expect(strip?.textContent).toContain("1 个主题页更新");
  });

  test("只有未归档时照常渲染卡片但不造「最近更新」标题；全空时不渲染", async () => {
    await act(async () => {
      renderPanel(
        <WikiUpdatePanel
          updates={[]}
          unfiledDocs={[unfiledDoc("u1", "草稿文档")]}
          unfiledTotal={1}
        />,
      );
    });
    const card = container.querySelector("#wiki-updates");
    expect(card).not.toBeNull();
    expect(container.querySelector("h2")).toBeNull();
    expect(card?.textContent).not.toContain("最近更新");
    expect(card?.className).not.toContain("min-h-");
    expect(card?.querySelector("#wiki-unfiled")?.textContent).toContain("未归档 1");

    await act(async () => {
      renderPanel(<WikiUpdatePanel updates={[]} />);
    });
    expect(container.innerHTML).toBe("");
  });
});
