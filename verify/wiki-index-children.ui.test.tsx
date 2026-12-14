// @vitest-environment jsdom
/**
 * 索引页空状态与引导（索引树可视化维护与自动归位方案 §8 P3）。
 *
 * 锁三件事：
 *   1. 空索引不再渲染成一片空白——给说明 + 真实的维护入口；
 *   2. 维护入口带 focus 参数，落到工作台时能选中当前索引；
 *   3. 维护入口只对库主渲染（接收者点进去会落到自己的工作台）。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT =
  true;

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

import type { ReaderTreeIndexNode } from "../src/lib/documents/reader-tree";
import { WikiIndexChildren } from "../src/components/wiki/WikiIndexChildren";

const emptyIndex = (id: string): ReaderTreeIndexNode => ({
  kind: "index",
  id,
  title: "技术",
  updatedAt: Date.now(),
  topicCount: 0,
  children: [],
});

const filledIndex = (id: string): ReaderTreeIndexNode => ({
  kind: "index",
  id,
  title: "技术",
  updatedAt: Date.now(),
  topicCount: 1,
  children: [
    {
      kind: "topic",
      id: "topic-a",
      title: "检索",
      updatedAt: Date.now(),
      pinned: false,
      sourceCount: 3,
      children: [],
      elsewhereCount: 0,
    },
  ],
});

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
});

describe("索引页空状态与引导", () => {
  test("空索引：给说明与维护入口，入口带 focus 参数", async () => {
    await act(async () => {
      root.render(<WikiIndexChildren node={emptyIndex("doc_index_1")} isOwner />);
    });

    expect(container.textContent).toContain("这个索引还没有子节点");
    expect(container.textContent).toContain("正文可以留空");

    const link = container.querySelector<HTMLAnchorElement>(
      'a[href="/docs/wiki/structure?focus=doc_index_1"]',
    );
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain("去索引工作台整理");
  });

  test("非库主看空索引：只有说明，没有维护入口", async () => {
    await act(async () => {
      root.render(<WikiIndexChildren node={emptyIndex("doc_index_1")} />);
    });

    expect(container.textContent).toContain("这个索引还没有子节点");
    expect(
      container.querySelector('a[href^="/docs/wiki/structure"]'),
    ).toBeNull();
  });

  test("有子节点：渲染目录，不出现空状态", async () => {
    await act(async () => {
      root.render(<WikiIndexChildren node={filledIndex("doc_index_2")} isOwner />);
    });

    expect(container.textContent).toContain("本索引包含");
    expect(container.textContent).toContain("检索");
    expect(container.textContent).not.toContain("这个索引还没有子节点");
  });

  test("非库主看有内容的索引：目录可见，维护目录入口隐藏", async () => {
    await act(async () => {
      root.render(<WikiIndexChildren node={filledIndex("doc_index_2")} />);
    });

    expect(container.textContent).toContain("本索引包含");
    expect(
      container.querySelector('a[href^="/docs/wiki/structure"]'),
    ).toBeNull();
  });
});
