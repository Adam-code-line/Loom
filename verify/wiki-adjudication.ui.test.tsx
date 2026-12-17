// @vitest-environment jsdom
/**
 * 待裁决队列（F2 简化）交互守卫：
 *   - 一篇文档一屏，最多展示前 3 条待确认，其余只报数量；
 *   - 未选判断时提交按钮不可用；两档选项为「都已核实，保留现状」/「需更正，写一句正确说法」；
 *   - 「记录裁决」只提交 docId + 决定（draft=false）；「让 AI 按我的裁决起草提案」带 draft=true；
 *   - 只读文档不显示 AI 起草按钮；30 天前的文档默认折叠在「更早」里；
 *   - 可跳过、可回退，看完一轮可回到上一条。
 */
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const { refreshMock } = vi.hoisted(() => ({ refreshMock: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: refreshMock }),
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

import { AdjudicationQueue } from "../src/components/wiki/AdjudicationQueue";
import type { LoadedAdjudicationDoc } from "../src/lib/wiki/adjudication";

const items: LoadedAdjudicationDoc[] = [
  {
    docId: "doc_a",
    docTitle: "定价策略",
    entries: [
      {
        key: "pending:doc_a:1",
        kind: "pending",
        excerpt: "8 人上限来自多个来源。",
        detail: "来自「## 待确认」小节",
      },
      {
        key: "pending:doc_a:2",
        kind: "pending",
        excerpt: "免费额度是否含税？",
        detail: "来自「## 待确认」小节",
      },
      {
        key: "pending:doc_a:3",
        kind: "pending",
        excerpt: "年付折扣是否适用于团队版？",
        detail: "来自「## 待确认」小节",
      },
      {
        key: "pending:doc_a:4",
        kind: "pending",
        excerpt: "第四条同篇待确认不应首屏展开。",
        detail: "来自「## 待确认」小节",
      },
      {
        key: "marker:doc_a:5",
        kind: "marker",
        excerpt: "团队营收是 100 万。",
        detail: "与本文已有说法不一致，待确认（数值不一致：100 vs 200）",
      },
    ],
    topics: [{ id: "topic_1", title: "营收口径" }],
    editable: true,
    older: false,
  },
  {
    docId: "doc_c",
    docTitle: "会议原则",
    entries: [
      {
        key: "pending:doc_c:1",
        kind: "pending",
        excerpt: "8 人上限来自多种转述。",
        detail: "来自「## 待确认」小节",
      },
    ],
    topics: [],
    editable: false,
    older: false,
  },
  {
    docId: "doc_old",
    docTitle: "旧会议纪要",
    entries: [
      {
        key: "pending:doc_old:1",
        kind: "pending",
        excerpt: "旧文档里的待确认。",
        detail: "来自「## 待确认」小节",
      },
    ],
    topics: [],
    editable: true,
    older: true,
  },
];

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

function render(node: ReactNode) {
  return root.render(node);
}

function buttons(): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll("button"));
}

function button(text: string): HTMLButtonElement {
  const found = buttons().find((b) => (b.textContent ?? "").includes(text));
  if (!found) throw new Error(`找不到按钮：${text}`);
  return found;
}

async function click(text: string): Promise<void> {
  await act(async () => {
    button(text).click();
  });
}

async function typeNote(value: string): Promise<void> {
  const textarea = container.querySelector("textarea");
  if (!textarea) throw new Error("找不到说明输入框");
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )?.set;
  await act(async () => {
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function sentBody(callIndex: number): unknown {
  const init = (fetchMock.mock.calls[callIndex] as unknown[])[1] as RequestInit;
  return JSON.parse(String(init.body));
}

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  refreshMock.mockClear();
  fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({ ok: true }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
});

describe("AdjudicationQueue", () => {
  test("一篇一屏：最多展示 3 条同篇待确认，其余只报数量，选项为两档", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    expect(container.querySelectorAll("article")).toHaveLength(1);
    const text = container.textContent ?? "";
    expect(text).toContain("第 1 / 2 篇");
    expect(text).toContain("一次只看一篇");
    expect(text).toContain("定价策略");
    expect(text).toContain("8 人上限来自多个来源。");
    expect(text).toContain("免费额度是否含税？");
    expect(text).toContain("年付折扣是否适用于团队版？");
    expect(text).not.toContain("第四条同篇待确认不应首屏展开。");
    expect(text).toContain("另有 2 条同篇待确认未展开，记录时一并处理。");
    expect(text).toContain("营收口径");
    expect(text).toContain("本篇待确认");
    expect(text).toContain("都已核实，保留现状");
    expect(text).toContain("需更正，写一句正确说法");
    expect(button("记录裁决").disabled).toBe(true);
    expect(button("让 AI 按我的裁决起草提案").disabled).toBe(true);
    expect(button("上一条").disabled).toBe(true);
    // 更早的文档默认折叠。
    expect(text).toContain("展开更早的待确认（30 天前更新）");
    expect(text).not.toContain("旧文档里的待确认。");
  });

  test("记录裁决只提交 docId + 决定；需更正必填说明，AI 按钮带 draft=true", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));

    await click("都已核实，保留现状");
    expect(button("记录裁决").disabled).toBe(false);
    expect(container.textContent).toContain("补充说明（可选）");
    expect(buttons().some((b) => (b.textContent ?? "").includes("让 AI 按我的裁决起草提案"))).toBe(
      false,
    );
    await click("记录裁决");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(sentBody(0)).toEqual({
      docId: "doc_a",
      decision: "resolved",
      note: "",
      draft: false,
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(container.textContent).toContain("已记录裁决，这篇文档的待确认不会再出现在待裁决清单里。");

    // 需更正：未写正确说法不能提交；写完后 AI 按钮提交 draft=true。
    await click("需更正，写一句正确说法");
    expect(container.textContent).toContain("正确说法（必填）");
    expect(button("记录裁决").disabled).toBe(true);
    expect(button("让 AI 按我的裁决起草提案").disabled).toBe(true);
    await typeNote("实际是 10 人上限。");
    expect(button("记录裁决").disabled).toBe(false);
    expect(button("让 AI 按我的裁决起草提案").disabled).toBe(false);
    await click("让 AI 按我的裁决起草提案");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sentBody(1)).toEqual({
      docId: "doc_a",
      decision: "neither",
      note: "实际是 10 人上限。",
      draft: true,
    });
    expect(container.textContent).toContain("签收前正文不会变化");
  });

  test("跳过到下一条：只读文档不显示 AI 起草按钮，只能记录裁决", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    await click("先跳过");
    const text = container.textContent ?? "";
    expect(text).toContain("第 2 / 2 篇");
    expect(text).toContain("8 人上限来自多种转述。");
    expect(text).not.toContain("8 人上限来自多个来源。");
    expect(text).toContain("只读文档");
    expect(text).toContain("只能记录裁决");
    expect(button("上一条").disabled).toBe(false);

    // 只读文档即便选了需更正也不显示 AI 起草按钮。
    await click("需更正，写一句正确说法");
    expect(buttons().some((b) => (b.textContent ?? "").includes("让 AI 按我的裁决起草提案"))).toBe(
      false,
    );
    await click("都已核实，保留现状");
    await click("记录裁决");
    expect(sentBody(0)).toEqual({
      docId: "doc_c",
      decision: "resolved",
      note: "",
      draft: false,
    });
  });

  test("可回退到上一条并清空未提交判断；看完一轮可回到上一条", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    await click("先跳过");
    expect(container.textContent).toContain("第 2 / 2 篇");

    // 在第二条上选了判断但不提交，回退后再回来应恢复未选状态。
    await click("都已核实，保留现状");
    expect(button("记录裁决").disabled).toBe(false);
    await click("上一条");
    expect(container.textContent).toContain("第 1 / 2 篇");
    expect(container.textContent).toContain("8 人上限来自多个来源。");
    expect(button("上一条").disabled).toBe(true);

    await click("先跳过");
    expect(container.textContent).toContain("第 2 / 2 篇");
    expect(button("记录裁决").disabled).toBe(true);

    await click("先跳过");
    expect(container.textContent).toContain("这一轮看完了");
    expect(container.textContent).toContain("未处理的还留在清单里");
    await click("回到上一条");
    expect(container.textContent).toContain("第 2 / 2 篇");
    expect(container.textContent).toContain("8 人上限来自多种转述。");
  });

  test("「更早」默认折叠，展开后独立成队，可再收起；空队列给平静空态", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    expect(container.textContent).not.toContain("旧文档里的待确认。");
    await click("展开更早的待确认");
    const text = container.textContent ?? "";
    expect(text).toContain("旧文档里的待确认。");
    expect(text).toContain("第 1 / 1 篇");
    expect(text).toContain("收起更早的待确认");
    // 更早一组单独一篇一屏，与当前组互不影响。
    expect(container.querySelectorAll("article")).toHaveLength(2);
    await click("收起更早的待确认");
    expect(container.textContent).not.toContain("旧文档里的待确认。");

    await act(async () => render(<AdjudicationQueue items={[]} />));
    expect(container.textContent).toContain("当前没有待确认的条目");
    expect(container.textContent).toContain("处理过的不会再出现");
  });

  test("深链定位到更早文档时自动展开并停在该篇", async () => {
    await act(async () => render(<AdjudicationQueue items={items} initialDocId="doc_old" />));
    const text = container.textContent ?? "";
    expect(text).toContain("旧文档里的待确认。");
    expect(text).toContain("第 1 / 1 篇");
    expect(text).toContain("收起更早的待确认");
  });
});
