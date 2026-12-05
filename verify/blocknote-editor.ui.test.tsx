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
import { readFileSync } from "node:fs";
import { join } from "node:path";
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
  /** live editor 的 create options（断言中文字典注入）。 */
  createOptions: null as Record<string, unknown> | null,
  /** SuggestionMenuController 收到的 props（断言 getItems 是函数）。 */
  suggestionControllers: [] as Array<{ trigger: string; getItems: unknown }>,
  /** replaceBlocks 是否同步派发"程序性回声"（模拟 BN 真实行为）。 */
  echoOnReplace: false,
  replaceCount: 0,
  /** updateBlock 调用记录（差异同步路径的断言用）。 */
  updatedBlocks: [] as Array<{ id: string; update: Record<string, unknown> }>,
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
      captured.replaceCount += 1;
      // BN 真实行为：整体替换会（同步）派发一次 onChange。组件必须吞掉
      // 这个"回声"，否则 emit → content 变 → 再 replace → 无限循环。
      if (captured.echoOnReplace) {
        captured.changeCb?.({ document: to });
      }
    }
    getTextCursorPosition() {
      return { block: captured.doc[0] };
    }
    insertBlocks() {}
    insertInlineContent() {}
    updateBlock(id: string, update: Record<string, unknown>) {
      captured.updatedBlocks.push({ id, update });
      const i = captured.doc.findIndex((d) => d.id === id);
      if (i >= 0) captured.doc[i] = { ...captured.doc[i], ...update };
    }
  }

  return {
    ...actual,
    BlockNoteEditor: {
      create: (options: Record<string, unknown> | undefined) => {
        if (options?.headless) return RealEditor.create(options as never);
        captured.createOptions = options ?? null;
        return new FakeEditor();
      },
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
  // 模拟中文字典下的一个 BN 默认项（真实环境 insertableBlocks 依赖运行时
  // 块注册表，vitest 里为空；这里用假项覆盖"中文标题 + 别名过滤"的契约）。
  getDefaultReactSlashMenuItems: () => [
    {
      title: "一级标题",
      subtext: "用于顶级标题",
      group: "标题",
      aliases: ["h1", "标题"],
      onItemClick: () => {},
    },
  ],
  SuggestionMenuController: (props: { triggerCharacter: string; getItems: unknown }) => {
    captured.suggestionControllers.push({
      trigger: props.triggerCharacter,
      getItems: props.getItems,
    });
    return null;
  },
}));

vi.mock("@blocknote/mantine", () => ({
  // 必须渲染 children：SuggestionMenuController 是 BlockNoteView 的子节点，
  // 返回 null 会让"getItems 是函数"的守卫永远测不到。
  BlockNoteView: (props: { children?: unknown }) => props.children as never,
}));

vi.mock("next-themes", () => ({ useTheme: () => ({ resolvedTheme: "light" }) }));

import { BlockNoteDocEditor } from "../src/components/docs/BlockNoteDocEditor";

const ORIGINAL = "## 标题\n\n开场一段。\n\n```chart\n{\"chartType\":\"bar\",\"data\":[]}\n```";

let root: Root | null = null;
let host: HTMLDivElement | null = null;

beforeEach(() => {
  captured.changeCb = null;
  captured.replacedWith = null;
  captured.createOptions = null;
  captured.suggestionControllers = [];
  captured.echoOnReplace = false;
  captured.replaceCount = 0;
  captured.updatedBlocks = [];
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

test("程序性 replaceBlocks 的同步回声不回流（防 Maximum update depth）", async () => {
  const onChange = vi.fn();
  await render(onChange);
  captured.echoOnReplace = true; // 模拟 BN 真实行为：替换会派发一次 onChange
  const restored = "# 恢复的版本\n\n旧内容。";
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={restored} onChange={onChange} />);
  });
  // 回声若被当成用户编辑 emit，父组件 content 变化会再触发替换 → 无限循环。
  expect(onChange).not.toHaveBeenCalled();
  expect(captured.replaceCount).toBe(1);
});

test("自己 emit 的 content 回流不再触发替换（lastEmitted 判据）", async () => {
  const onChange = vi.fn();
  await render(onChange);
  const edited = [
    {
      id: "p-x",
      type: "paragraph",
      props: {},
      content: [{ type: "text", text: "用户改过了。" }],
    },
  ];
  await act(async () => {
    captured.changeCb?.({ document: edited });
  });
  const emitted = onChange.mock.calls[0][0] as string;
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={emitted} onChange={onChange} />);
  });
  expect(captured.replaceCount).toBe(0);
});

test("中文字典注入 + slash/[[ 的 getItems 是 async 函数（防 t is not a function）", async () => {
  await render(() => {});
  const dict = captured.createOptions?.dictionary as { locale?: string } | undefined;
  expect(dict?.locale).toBe("zh");

  const slash = captured.suggestionControllers.find((c) => c.trigger === "/");
  expect(slash).toBeDefined();
  expect(typeof slash!.getItems).toBe("function");
  const getItems = slash!.getItems as (q: string) => Promise<Array<{ title: string }>>;
  const items = await getItems("");
  expect(Array.isArray(items)).toBe(true);
  expect(items.length).toBeGreaterThan(0);
  // 中文 query 与别名过滤都要能用（typing "标题"/"h1" 都能命中）。
  expect((await getItems("标题")).some((i) => i.title === "一级标题")).toBe(true);
  expect((await getItems("h1")).some((i) => i.title === "一级标题")).toBe(true);
  expect(await getItems("zzz-不存在")).toHaveLength(0);

  const wiki = captured.suggestionControllers.find((c) => c.trigger === "[[");
  if (wiki) expect(typeof wiki.getItems).toBe("function");
});

test("守卫：编辑面里 Loom 块只读——不得挂 BlockEditPanel（双事实来源 = 反复丢数据）", () => {
  // 表单保存曾横跨 BN 节点 props.data 与围栏原文 props.raw 两个事实来源，
  // 实测反复丢数据（diff 误当全量、data/raw 漂移、updateBlock DOM 竞态）。
  // B 档拍板：编辑面只读，配置修改走源码模式 / AI 重新生成。
  // 只查 import 与 JSX 标签（注释里提到这个名字不算）。
  // B2 解耦后 Loom 块渲染在 blocknote-schema.tsx，两个文件都要守。
  const sources = ["BlockNoteDocEditor.tsx", "blocknote-schema.tsx"].map((file) =>
    readFileSync(join(import.meta.dirname, `../src/components/docs/${file}`), "utf8"),
  );
  for (const src of sources) {
    expect(src).not.toContain('from "@/components/render/BlockEditPanel"');
    expect(src).not.toContain("<BlockEditPanel");
  }
});

test("外部 patch 段落（结构不变）→ 逐块 updateBlock，不整体重建 Loom 块", async () => {
  // 链路：挂载 1 段 → 灌 ORIGINAL（3 块，结构变化 → replaceBlocks）
  //        → 再 patch 一段文字（同形状 → 差异路径，仅那一块 updateBlock）。
  const BASE = "开场一段。";
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={BASE} onChange={() => {}} />);
  });
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={ORIGINAL} onChange={() => {}} />);
  });
  expect(captured.replaceCount).toBe(1); // 结构变化走整体替换

  const patched = ORIGINAL.replace("开场一段。", "开场改了。");
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={patched} onChange={() => {}} />);
  });
  expect(captured.replaceCount).toBe(1); // 不再整体重建（firstChild 竞态来源）
  expect(captured.updatedBlocks).toHaveLength(1);
  const text = JSON.stringify(captured.updatedBlocks[0]);
  expect(text).toContain("开场改了。");
  expect(text).not.toContain("loomBlock"); // 改的是 markdown 段，不是 Loom 块
});

test("外部 content 解析结果与文档无实质差异 → 不做任何节点操作", async () => {
  const BASE = "开场一段。";
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={BASE} onChange={() => {}} />);
  });
  await act(async () => {
    root!.render(<BlockNoteDocEditor content={ORIGINAL} onChange={() => {}} />);
  });
  expect(captured.replaceCount).toBe(1);
  // 尾部换行在解析层被剥掉：逐块指纹全同 → 零操作（不再整体重建）。
  await act(async () => {
    root!.render(
      <BlockNoteDocEditor content={`${ORIGINAL}\n`} onChange={() => {}} />,
    );
  });
  expect(captured.replaceCount).toBe(1);
  expect(captured.updatedBlocks).toHaveLength(0);
});

test("守卫：TableBlock 的 hooks 必须全部在条件 return 之前", () => {
  // hook 在 early return 之后，data 空与非空切换时 hook 数量变化 →
  // "Rendered fewer hooks than expected"（实测故障）。
  const src = readFileSync(
    join(import.meta.dirname, "../src/components/render/TableBlock.tsx"),
    "utf8",
  );
  const firstReturn = src.indexOf("return (");
  const lastHook = src.lastIndexOf("useMemo(");
  expect(lastHook).toBeGreaterThan(0);
  expect(lastHook).toBeLessThan(firstReturn);
});
