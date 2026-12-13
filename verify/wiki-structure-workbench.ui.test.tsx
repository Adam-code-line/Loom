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
