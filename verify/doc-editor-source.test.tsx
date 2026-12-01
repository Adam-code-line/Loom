// @vitest-environment jsdom
/**
 * 源码模式编辑器内核的组件级回归（编辑器升级方案 P0/P1）。
 *
 * 排障背景（2026-12-01）：P3 重写 MarkdownSourceEditor 时 updateListener 里
 * **docChanged → onChange 的转发被弄丢**——源码模式打字不触发保存，内容只活
 * 在内存里、刷新即丢。这正是"文档保存不方便"体感的真凶之一。
 *
 * 纯函数测不到这条链：它活在 CM 的 updateListener 闭包里。这里 mock 掉
 * codemirror 内核（捕获传进去的 extensions 与 view 实例），直接驱动 fake update：
 *   1. docChanged 的 update 必须触发 onChange（本测试的存在意义）；
 *   2. 只有选区变化不触发 onChange（不产生假保存）；
 *   3. 外部 value 变化（回滚/撤销）必须向 view 派发整体替换。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const captured = vi.hoisted(() => ({
  config: null as { doc: string; extensions: unknown[] } | null,
  instances: [] as Array<{ dispatchCalls: unknown[] }>,
}));

vi.mock("codemirror", () => {
  class FakeView {
    config: { doc: string; extensions: unknown[] };
    dispatchCalls: unknown[] = [];
    constructor(cfg: { doc: string; extensions: unknown[] }) {
      this.config = cfg;
      captured.config = cfg;
      captured.instances.push(this);
    }
    get state() {
      const doc = this.config.doc;
      return {
        doc: { toString: () => doc, lineAt: () => ({ from: 0, text: "" }) },
        selection: { main: { head: 0 } },
        replaceSelection: () => ({}),
      };
    }
    destroy() {}
    dispatch(change: unknown) {
      this.dispatchCalls.push(change);
    }
    focus() {}
  }
  const EditorView = Object.assign(FakeView, {
    lineWrapping: [],
    theme: () => [],
    updateListener: { of: (fn: unknown) => ({ __updateListener: fn }) },
    domEventHandlers: () => [],
    contentAttributes: { of: () => [] },
  });
  return { basicSetup: [], EditorView };
});

vi.mock("@codemirror/lang-markdown", () => ({ markdown: () => [] }));

import { MarkdownSourceEditor } from "../src/components/docs/MarkdownSourceEditor";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  captured.config = null;
  captured.instances = [];
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  host?.remove();
  root = null;
  host = null;
});

async function render(value: string, onChange: (next: string) => void) {
  await act(async () => {
    root!.render(
      <MarkdownSourceEditor value={value} onChange={onChange} linkTargets={undefined} />,
    );
  });
  expect(captured.config, "CM view 应已创建").toBeTruthy();
  return captured.config!;
}

function findListener(extensions: unknown[]): (update: unknown) => void {
  for (const ext of extensions) {
    const found = ext as { __updateListener?: (update: unknown) => void };
    if (found?.__updateListener) return found.__updateListener;
  }
  throw new Error("updateListener 未接线：docChanged → onChange 的转发丢了");
}

test("docChanged 的 update 必须触发 onChange（排障回归：转发不能丢）", async () => {
  const onChange = vi.fn();
  const config = await render("原文", onChange);
  const listener = findListener(config.extensions);

  listener({
    docChanged: true,
    state: { doc: { toString: () => "改过的内容" }, selection: { main: { head: 0 } } },
  });
  expect(onChange).toHaveBeenCalledWith("改过的内容");
});

test("只有选区变化不触发 onChange（不产生假保存）", async () => {
  const onChange = vi.fn();
  const config = await render("原文", onChange);
  const listener = findListener(config.extensions);

  listener({
    docChanged: false,
    state: { doc: { toString: () => "原文" }, selection: { main: { head: 3 } } },
  });
  expect(onChange).not.toHaveBeenCalled();
});

test("外部 value 变化（回滚/撤销）必须向 view 派发整体替换", async () => {
  const onChange = vi.fn();
  await render("版本一", onChange);
  const view = captured.instances[captured.instances.length - 1];
  expect(view.dispatchCalls).toHaveLength(0); // 初次挂载不重复派发

  await act(async () => {
    root!.render(<MarkdownSourceEditor value="版本二" onChange={onChange} />);
  });
  const last = view.dispatchCalls.at(-1) as
    | { changes: { from: number; to: number; insert: string } }
    | undefined;
  expect(last).toBeTruthy();
  expect(last!.changes.insert).toBe("版本二");
  expect(last!.changes.from).toBe(0);
});
