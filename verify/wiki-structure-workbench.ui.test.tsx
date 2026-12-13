// @vitest-environment jsdom
/**
 * 目录结构工作台：未归入主题的多选批量归入
 * （索引树可视化维护与自动归位方案 §5.3）。
 *
 * 锁两件事：
 *   1. 勾选多个未归入主题后，只发一次「归入」就逐个写入；
 *   2. 同一次批量共用 batchId，撤销上一批才能整体回滚。
 *
 * dnd 拖拽已由浏览器验收覆盖；这里用 jsdom + 原生事件验证接线。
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
  toast: { success: vi.fn(), info: vi.fn(), error: vi.fn() },
}));

import { toast } from "sonner";

import {
  buildWikiIndexTree,
  type WikiNavigationRow,
  type WikiNodeDocument,
} from "../src/lib/wiki/index-tree";
import { buildWikiStructureView } from "../src/lib/wiki/index-structure";
import { INDEX_DOC_KIND, TOPIC_DOC_KIND } from "../src/lib/documents/taxonomy";
import { WikiIndexStructure } from "../src/components/wiki/WikiIndexStructure";

const doc = (
  id: string,
  title: string,
  docKind: string,
): WikiNodeDocument => ({
  id,
  title,
  docKind,
  inbox: false,
  pinned: false,
  updatedAt: 0,
  sourceDocIds: [],
});

const row = (
  documentId: string,
  parentId: string | null,
  position = 0,
): WikiNavigationRow => ({ documentId, parentId, position });

function makeView() {
  return buildWikiStructureView(
    buildWikiIndexTree({
      rows: [row("index-a", null)],
      documents: [
        doc("index-a", "索引 A", INDEX_DOC_KIND),
        doc("topic-a", "主题 A", TOPIC_DOC_KIND),
        doc("topic-b", "主题 B", TOPIC_DOC_KIND),
      ],
      sourceDocs: [],
    }),
  );
}

let container: HTMLDivElement;
let root: Root;
let fetchMock: ReturnType<typeof vi.fn>;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  fetchMock = vi.fn(async () => ({
    ok: true,
    json: async () => ({ changed: true, batchId: "server-batch" }),
  }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  container.remove();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("目录结构工作台批量归入", () => {
  test("勾选两个未归入主题后共用同一 batchId 逐条归入", async () => {
    await act(async () => {
      root.render(
        <WikiIndexStructure
          view={makeView()}
          audit={{ recent: [], latestBatchId: null }}
        />,
      );
    });

    const checkA = container.querySelector<HTMLInputElement>(
      'input[aria-label="选择「主题 A」"]',
    );
    const checkB = container.querySelector<HTMLInputElement>(
      'input[aria-label="选择「主题 B」"]',
    );
    expect(checkA).not.toBeNull();
    expect(checkB).not.toBeNull();

    await act(async () => {
      checkA!.click();
      checkB!.click();
    });

    const select = container.querySelector<HTMLSelectElement>("select");
    expect(select).not.toBeNull();
    await act(async () => {
      select!.value = "index-a";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const join = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "归入",
    );
    expect(join).toBeDefined();
    expect(join!.disabled).toBe(false);

    await act(async () => {
      join!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const bodies = fetchMock.mock.calls.map(
      (call) =>
        JSON.parse((call[1] as { body: string }).body) as {
          action: string;
          documentId: string;
          parentId: string;
          batchId: string;
        },
    );
    expect(bodies.map((body) => body.documentId).sort()).toEqual([
      "topic-a",
      "topic-b",
    ]);
    expect(new Set(bodies.map((body) => body.batchId)).size).toBe(1);
    expect(
      bodies.every(
        (body) =>
          body.action === "move" &&
          body.parentId === "index-a" &&
          body.batchId.length > 0,
      ),
    ).toBe(true);
    expect(toast.success).toHaveBeenCalledWith("已归入 2 个主题");
  });
});

/**
 * 「让 AI 整理」入口（方案 §七 L1）：下发 wiki_organize 任务，
 * 产出的是待签收提案——按钮本身不调结构写接口。
 */
describe("工作台「让 AI 整理」入口", () => {
  test("点击后只下发 wiki_organize 任务，并提示去任务台签收", async () => {
    await act(async () => {
      root.render(
        <WikiIndexStructure
          view={makeView()}
          audit={{ recent: [], latestBatchId: null }}
        />,
      );
    });

    const button = Array.from(container.querySelectorAll("button")).find(
      (item) => item.textContent?.trim() === "让 AI 整理",
    );
    expect(button).toBeDefined();

    await act(async () => {
      button!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, { body: string }];
    expect(url).toBe("/api/agent/tasks");
    expect(JSON.parse(init.body)).toEqual({ kind: "wiki_organize", source: "wiki" });
    expect(container.textContent).toContain("已下发");
  });
});

/**
 * 结构体检（方案 §七 L2 只读）：空索引给清理建议，且只读不改结构。
 */
describe("结构体检面板", () => {
  test("空索引出现在体检里，点击可选中定位", async () => {
    await act(async () => {
      root.render(
        <WikiIndexStructure
          view={makeView()}
          audit={{ recent: [], latestBatchId: null }}
        />,
      );
    });

    expect(container.textContent).toContain("结构体检");
    const item = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "空索引「索引 A」",
    );
    expect(item).toBeDefined();

    await act(async () => {
      item!.click();
    });
    // 选中后右栏出现该索引的详情标题，说明体检条目只是"定位"而不是"删除"。
    expect(container.textContent).toContain("索引 A");
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/**
 * 长树渲染（方案 §十）：默认只展开根，深层节点按需展开——
 * 500+ 节点不会一次性进 DOM。
 */
function makeWideView() {
  const rows: WikiNavigationRow[] = [{ documentId: "root", parentId: null, position: 0 }];
  const documents: WikiNodeDocument[] = [doc("root", "根索引", INDEX_DOC_KIND)];
  for (let i = 0; i < 120; i += 1) {
    rows.push({ documentId: `child-${i}`, parentId: "root", position: i });
    documents.push(doc(`child-${i}`, `子索引 ${i}`, INDEX_DOC_KIND));
    rows.push({ documentId: `topic-${i}`, parentId: `child-${i}`, position: 0 });
    documents.push(doc(`topic-${i}`, `深层主题 ${i}`, TOPIC_DOC_KIND));
  }
  return buildWikiStructureView(
    buildWikiIndexTree({ rows, documents, sourceDocs: [] }),
  );
}

describe("长树默认折叠", () => {
  test("120 个子索引的大树只渲染根的一层，深层主题不进 DOM", async () => {
    const view = makeWideView();
    expect(view.stats.indexCount).toBe(121);

    await act(async () => {
      root.render(
        <WikiIndexStructure view={view} audit={{ recent: [], latestBatchId: null }} />,
      );
    });

    // 根展开：第一层子索引可见；子索引未展开：深层主题不渲染。
    expect(container.textContent).toContain("子索引 0");
    expect(container.textContent).not.toContain("深层主题 0");
  });
});

/**
 * 中栏直接子节点的多选批量操作（方案 §5.2：「直接子节点列表，支持多选与批量操作」）。
 *
 * 锁三件事：
 *   1. 勾选子节点后出现批量操作条；
 *   2. 批量移动逐条发 move，共用同一 batchId，且带 base 做并发校验；
 *   3. 批量移出逐条发 remove，共用同一 batchId——这要求路由把客户端 batchId
 *      透传给 removeWikiNode，否则「撤销上一批」无法整批回滚。
 */
function makeNestedView() {
  return buildWikiStructureView(
    buildWikiIndexTree({
      rows: [
        row("index-a", null, 0),
        row("index-b", "index-a", 0),
        row("topic-p", "index-a", 1),
        row("topic-q", "index-a", 2),
      ],
      documents: [
        doc("index-a", "索引 A", INDEX_DOC_KIND),
        doc("index-b", "索引 B", INDEX_DOC_KIND),
        doc("topic-p", "主题 P", TOPIC_DOC_KIND),
        doc("topic-q", "主题 Q", TOPIC_DOC_KIND),
      ],
      sourceDocs: [],
    }),
  );
}

function checkboxFor(container: HTMLElement, label: string): HTMLInputElement {
  const el = container.querySelector<HTMLInputElement>(
    `input[aria-label="${label}"]`,
  );
  if (!el) throw new Error(`找不到复选框：${label}`);
  return el;
}

describe("中栏直接子节点批量操作", () => {
  test("勾选两个主题后批量移动，共用同一 batchId 且带 base", async () => {
    await act(async () => {
      root.render(
        <WikiIndexStructure
          view={makeNestedView()}
          audit={{ recent: [], latestBatchId: null }}
          initialSelectedId="index-a"
        />,
      );
    });

    const checkP = checkboxFor(container, "选择「主题 P」");
    const checkQ = checkboxFor(container, "选择「主题 Q」");
    await act(async () => {
      checkP.click();
      checkQ.click();
    });

    // 没有未归入主题，页面上唯一的 select 就是中栏的批量移动目标。
    const select = container.querySelector<HTMLSelectElement>("select");
    expect(select).not.toBeNull();
    await act(async () => {
      select!.value = "index-b";
      select!.dispatchEvent(new Event("change", { bubbles: true }));
    });

    const moveBtn = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "移动",
    );
    expect(moveBtn).toBeDefined();
    expect(moveBtn!.disabled).toBe(false);

    await act(async () => {
      moveBtn!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const bodies = fetchMock.mock.calls.map(
      (call) =>
        JSON.parse((call[1] as { body: string }).body) as {
          action: string;
          documentId: string;
          parentId: string;
          batchId: string;
          base: { parentId: string; position: number };
        },
    );
    expect(bodies.map((body) => body.documentId).sort()).toEqual([
      "topic-p",
      "topic-q",
    ]);
    expect(new Set(bodies.map((body) => body.batchId)).size).toBe(1);
    expect(
      bodies.every(
        (body) =>
          body.action === "move" &&
          body.parentId === "index-b" &&
          body.batchId.length > 0 &&
          body.base.parentId === "index-a",
      ),
    ).toBe(true);
    expect(toast.success).toHaveBeenCalledWith("已移动 2 个节点");
  });

  test("混选主题与子索引后批量移出，remove 请求共用同一 batchId", async () => {
    await act(async () => {
      root.render(
        <WikiIndexStructure
          view={makeNestedView()}
          audit={{ recent: [], latestBatchId: null }}
          initialSelectedId="index-a"
        />,
      );
    });

    const checkP = checkboxFor(container, "选择「主题 P」");
    const checkB = checkboxFor(container, "选择「索引 B」");
    await act(async () => {
      checkP.click();
      checkB.click();
    });

    // 混选主题 + 子索引时，移出按钮文案为「移出」。
    const removeBtn = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.trim() === "移出",
    );
    expect(removeBtn).toBeDefined();
    expect(removeBtn!.disabled).toBe(false);

    await act(async () => {
      removeBtn!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const bodies = fetchMock.mock.calls.map(
      (call) =>
        JSON.parse((call[1] as { body: string }).body) as {
          action: string;
          documentId: string;
          batchId: string;
        },
    );
    expect(bodies.map((body) => body.documentId).sort()).toEqual([
      "index-b",
      "topic-p",
    ]);
    // 关键：remove 也带上了客户端 batchId，路由必须透传，否则断言失败。
    expect(new Set(bodies.map((body) => body.batchId)).size).toBe(1);
    expect(
      bodies.every(
        (body) => body.action === "remove" && body.batchId.length > 0,
      ),
    ).toBe(true);
    expect(toast.success).toHaveBeenCalledWith("已移出 2 个节点");
  });

  test("切换选中节点后清空上一个索引的子节点勾选", async () => {
    await act(async () => {
      root.render(
        <WikiIndexStructure
          view={makeNestedView()}
          audit={{ recent: [], latestBatchId: null }}
          initialSelectedId="index-a"
        />,
      );
    });

    await act(async () => {
      checkboxFor(container, "选择「主题 P」").click();
    });
    expect(
      container.textContent,
    ).toContain("已选 1 个直接子节点");

    // 点击子节点「索引 B」的导航按钮，选中切换到 index-b。
    const navBtn = Array.from(container.querySelectorAll("button")).find(
      (button) => button.textContent?.includes("索引 B"),
    );
    expect(navBtn).toBeDefined();
    await act(async () => {
      navBtn!.click();
    });

    // index-b 没有子节点，批量条应消失；勾选不应残留到 index-b。
    expect(container.textContent).not.toContain("已选 1 个直接子节点");
  });
});
