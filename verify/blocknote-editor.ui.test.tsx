// @vitest-environment jsdom
/**
 * BlockNote 编辑面的组件级回归（编辑器升级方案 P2）。
 *
 * 序列化纯函数已有 verify/blocknote-roundtrip.test.ts 锁着；这里锁的是
 * 纯函数照不到的三条组件机制（mock 掉 BN 内核，直接驱动 fake editor）：
 *   1. **未编辑透传**：doc 内容没变时 onChange 必须发原文（逐字节），
 *      remark 规整不许污染未动过的段落；
 *   2. **编辑输出**：doc 变化后 onChange 走序列化（围栏原文仍在）；
 *   3. **外部改写同步**：content 从外面变（回滚/撤销）时整体替换文档。
 */
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

interface FakeDoc {
  id: string;
  type: string;
  props: Record<string, unknown>;
  content?: Array<{ type: string; text: string }>;
}

const captured = vi.hoisted(() => ({
  /** 组件注册的 onChange 回调（参数与 BN 一致：{ document }）。 */
  changeCb: null as ((e: { document: FakeDoc[] }) => void) | null,
  doc: [] as FakeDoc[],
  replacedWith: null as FakeDoc[] | null,
  initialDoc: null as FakeDoc[] | null,
}));

vi.mock("@blocknote/core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@blocknote/core")>();
  const RealEditor = actual.BlockNoteEditor;

  // React 侧实例走 fake；headless 转换器（serialize 层）保留真实现——
  // 组件的透传/序列化判据跑的就是真实转换逻辑。
  class FakeEditor {
    constructor() {
      captured.changeCb = null;
    }
    get document() {
      return captured.doc;
    }
    onChange(cb: (e: { document: FakeDoc[] }) => void) {
      captured.changeCb = cb;
      return () => {
        captured.changeCb = null;
      };
    }
    replaceBlocks(_from: unknown, to: FakeDoc[]) {
      captured.replacedWith = to;
      captured.doc = to;
    }
    getTextCursorPosition() {
      return { block: captured.doc[0] };
    }
    insertBlocks() {}
    insertInlineContent() {}
    updateBlock() {}
  }

  return {
    ...actual,
    BlockNoteEditor: {
      create: (options: { headless?: boolean } | undefined) =>
        options?.headless ? RealEditor.create(options as never) : new FakeEditor(),
    },
  };
});

vi.mock("@blocknote/react", () => ({
  // spec 要够完整：BN schema 初始化会读 config/implementation/extensions。
  createReactBlockSpec: () => () => ({
    config: {
      type: "loomBlock",
      propSchema: { kind: { default: "" }, data: { default: "" }, raw: { default: "" } },
      content: "none",
    },
    implementation: { render: () => ({ dom: document.createElement("div") }) },
    extensions: undefined,
  }),
  getDefaultReactSlashMenuItems: () => [],
  SuggestionMenuController: () => null,
}));

vi.mock("@blocknote/mantine", () => ({
  BlockNoteView: () => null,
}));

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));

import { BlockNoteDocEditor } from "../src/components/docs/BlockNoteDocEditor";

const ORIGINAL = "## 标题\n\n开场一段。\n\n```chart\n{\"chartType\":\"bar\",\"data\":[]}\n```";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  captured.changeCb = null;
  captured.replacedWith = null;
  captured.doc = [
    {
      id: "p-a",
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "开场一段。" }],
    },
  ];
  captured.initialDoc = captured.doc;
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

async function render(onChange: (next: string) => void) {
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={ORIGINAL} onChange={onChange} />);
  });
}

test("doc 未变化时 onChange 透传原文（逐字节，不是序列化产物）", async () => {
  const onChange = vi.fn();
  await render(onChange);

  // 编辑器初始化就 fire 一次"没变"的通知（焦点/选区变化也会触发 onChange）。
  await act(async () => {
    captured.changeCb?.({ document: captured.doc });
  });
  expect(onChange).toHaveBeenCalledWith(ORIGINAL);
});

test("doc 变化后走序列化输出，围栏原文仍在", async () => {
  const onChange = vi.fn();
  await render(onChange);

  const edited = [
    {
      id: "p-a2",
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "开场改过了。" }],
    },
    // 用户没动围栏：它原样留在文档里，序列化后必须逐字节回来。
    {
      id: "f-1",
      type: "loomBlock",
      props: {
        kind: "chart",
        data: JSON.stringify({ chartType: "bar", data: [] }),
        raw: '```chart\n{"chartType":"bar","data":[]}\n```',
      },
    },
  ];
  await act(async () => {
    captured.changeCb?.({ document: edited });
  });
  expect(onChange).toHaveBeenCalledTimes(1);
  const out = onChange.mock.calls[0][0] as string;
  expect(out).toContain("开场改过了。");
  expect(out).toContain('```chart\n{"chartType":"bar","data":[]}\n```');
});

test("改了又改回原样：仍透传原文（fingerprint 判据）", async () => {
  const onChange = vi.fn();
  await render(onChange);

  const edited = [
    {
      id: "p-other",
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "开场一段。" }],
    },
  ];
  await act(async () => {
    captured.changeCb?.({ document: edited });
  });
  expect(onChange).toHaveBeenCalledWith(ORIGINAL);
});

test("外部 content 改写（回滚/撤销）→ 整体替换编辑器文档", async () => {
  await render(() => {});
  const restored = "# 恢复的版本\n\n旧内容。";
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={restored} onChange={() => {}} />);
  });
  expect(captured.replacedWith).not.toBeNull();
  // 新文档由序列化层解析而来：首段文本来自 restored。
  const text = JSON.stringify(captured.replacedWith);
  expect(text).toContain("恢复的版本");
});
