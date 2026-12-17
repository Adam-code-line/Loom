// @vitest-environment jsdom
/**
 * 待裁决队列（F2）交互守卫：
 *   - 一次只渲染一条，可「先跳过」到下一条；
 *   - 未选判断时两个提交按钮都不可用；选项随条目类型收窄；
 *   - 「记录裁决」只提交决定（draft=false）；「让 AI 按我的裁决起草提案」带 draft=true；
 *   - 只读文档（draftable=false）不显示 AI 起草按钮。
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
import type { LoadedAdjudicationItem } from "../src/lib/wiki/adjudication";

const items: LoadedAdjudicationItem[] = [
  {
    key: "conflict:1",
    kind: "conflict",
    detail: "数值不一致：100 vs 200",
    claims: [
      { docId: "doc_a", docTitle: "定价策略", excerpt: "2024 年团队营收是 100 万。" },
      { docId: "doc_b", docTitle: "渠道管理", excerpt: "2024 年团队营收是 200 万。" },
    ],
    topics: [{ id: "topic_1", title: "营收口径" }],
    editableDocIds: ["doc_a", "doc_b"],
    draftable: true,
  },
  {
    key: "pending:2",
    kind: "pending",
    detail: "来自「## 待确认」小节",
    claims: [{ docId: "doc_c", docTitle: "会议原则", excerpt: "8 人上限来自多种转述。" }],
    topics: [],
    editableDocIds: [],
    draftable: false,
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
  test("一条一屏：首条显示两种说法与所属主题，选项为四档，未选时不可提交", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    expect(container.querySelectorAll("article")).toHaveLength(1);
    const text = container.textContent ?? "";
    expect(text).toContain("第 1 / 2 条");
    expect(text).toContain("说法 A");
    expect(text).toContain("说法 B");
    expect(text).toContain("2024 年团队营收是 100 万。");
    expect(text).toContain("营收口径");
    expect(text).toContain("疑似矛盾");
    expect(text).not.toContain("8 人上限来自多种转述。");
    expect(text).toContain("采纳 A 说法");
    expect(text).toContain("保留双方，注明适用条件");
    expect(button("记录裁决").disabled).toBe(true);
    expect(button("让 AI 按我的裁决起草提案").disabled).toBe(true);
    expect(button("上一条").disabled).toBe(true);
  });

  test("记录裁决只提交决定；保留双方必填说明，AI 按钮带 draft=true", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    await click("采纳 A 说法");
    expect(button("记录裁决").disabled).toBe(false);
    await click("记录裁决");
    const firstBody = JSON.parse(String((fetchMock.mock.calls[0] as unknown[])[1] && ((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body));
    expect(firstBody).toEqual({
      key: "conflict:1",
      decision: "adopt_a",
      note: "",
      draft: false,
    });
    expect(refreshMock).toHaveBeenCalledTimes(1);

    // 保留双方：未写适用条件不能提交；写完后 AI 按钮提交 draft=true。
    await click("保留双方，注明适用条件");
    expect(button("让 AI 按我的裁决起草提案").disabled).toBe(true);
    await typeNote("A 适用于默认配置，B 适用于开启压缩后。");
    expect(button("让 AI 按我的裁决起草提案").disabled).toBe(false);
    await click("让 AI 按我的裁决起草提案");
    const secondInit = (fetchMock.mock.calls[1] as unknown[])[1] as RequestInit;
    expect(JSON.parse(String(secondInit.body))).toEqual({
      key: "conflict:1",
      decision: "keep_both",
      note: "A 适用于默认配置，B 适用于开启压缩后。",
      draft: true,
    });
  });

  test("跳过到下一条：选项收窄为两项，只读文档不显示 AI 起草按钮", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    await click("先跳过");
    const text = container.textContent ?? "";
    expect(text).toContain("第 2 / 2 条");
    expect(text).toContain("8 人上限来自多种转述。");
    expect(text).not.toContain("2024 年团队营收是 100 万。");
    expect(text).toContain("已核实，保留现状");
    expect(text).toContain("需更正，写一句正确说法");
    expect(text).not.toContain("采纳 A 说法");
    expect(buttons().some((b) => (b.textContent ?? "").includes("让 AI 按我的裁决起草提案"))).toBe(
      false,
    );
    expect(container.textContent).toContain("只能记录裁决");

    await click("已核实，保留现状");
    await click("记录裁决");
    const body = JSON.parse(
      String(((fetchMock.mock.calls[0] as unknown[])[1] as RequestInit).body),
    );
    expect(body).toEqual({ key: "pending:2", decision: "resolved", note: "", draft: false });
  });

  test("可回退到上一条并清空未提交判断；看完一轮可回到上一条", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    await click("先跳过");
    expect(container.textContent).toContain("第 2 / 2 条");
    expect(button("上一条").disabled).toBe(false);

    // 在第二条上选了判断但不提交，回退后再回来应恢复未选状态。
    await click("已核实，保留现状");
    expect(button("记录裁决").disabled).toBe(false);
    await click("上一条");
    expect(container.textContent).toContain("第 1 / 2 条");
    expect(container.textContent).toContain("2024 年团队营收是 100 万。");
    expect(button("上一条").disabled).toBe(true);

    await click("先跳过");
    expect(container.textContent).toContain("第 2 / 2 条");
    expect(button("记录裁决").disabled).toBe(true);

    await click("先跳过");
    expect(container.textContent).toContain("这一轮看完了");
    await click("回到上一条");
    expect(container.textContent).toContain("第 2 / 2 条");
    expect(container.textContent).toContain("8 人上限来自多种转述。");
  });

  test("跳到最后显示「这一轮看完了」并可从头再看；空队列给平静空态", async () => {
    await act(async () => render(<AdjudicationQueue items={items} />));
    await click("先跳过");
    await click("先跳过");
    expect(container.textContent).toContain("这一轮看完了");
    expect(container.textContent).toContain("还有 2 条留在清单里");
    await click("从头再看");
    expect(container.textContent).toContain("第 1 / 2 条");

    await act(async () => render(<AdjudicationQueue items={[]} />));
    expect(container.textContent).toContain("当前没有待裁决的分歧");
  });
});
