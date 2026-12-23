import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import {
  DEFAULT_DOC_ONLY_PROMPT,
  MAX_DOC_REFS_PER_MESSAGE,
  mergeDocRefs,
  normalizeDocRefs,
  renderDocRefContext,
  type ChatDocRef,
  type DocRefInjectDoc,
} from "../src/lib/chat/doc-refs";
import { extractConversationSources } from "../src/lib/chat/conversation-sources";
import {
  messageWriteData,
  parseDocRefsMeta,
  toChatMessage,
  type MessageRow,
} from "../src/lib/db-mappers";
import type { ChatMessage } from "../src/lib/chat/types";

function doc(overrides: Partial<DocRefInjectDoc> & { id: string }): DocRefInjectDoc {
  return {
    title: "部署手册",
    summary: "服务部署步骤",
    content: "第一步：装依赖\n第二步：起服务",
    inbox: false,
    ...overrides,
  };
}

function ref(overrides: Partial<ChatDocRef> & { id: string }): ChatDocRef {
  return { title: "部署手册", mode: "full", ...overrides };
}

describe("文档引用：规范化与合并", () => {
  it("清洗坏条目、同 id 后者覆盖、按上限截断", () => {
    const refs = normalizeDocRefs([
      null,
      { id: "  ", title: "空 id", mode: "full" },
      { id: "d1", title: " 旧标题 ", mode: "full" },
      { id: "d1", title: "新标题", mode: "reference" },
      { id: "d2", title: "第二篇", mode: "bad-mode" },
      "not-object",
    ]);
    expect(refs).toEqual([
      { id: "d1", title: "新标题", mode: "reference" },
      { id: "d2", title: "第二篇", mode: "reference" },
    ]);

    const many = Array.from({ length: MAX_DOC_REFS_PER_MESSAGE + 2 }, (_, i) => ({
      id: `d${i}`,
      title: `文档 ${i}`,
      mode: "full",
    }));
    expect(normalizeDocRefs(many)).toHaveLength(MAX_DOC_REFS_PER_MESSAGE);
  });

  it("合并且同 id 更新模式，超出上限计入 overflow", () => {
    const current = [ref({ id: "d1", mode: "full" })];
    const result = mergeDocRefs(current, [
      ref({ id: "d1", mode: "reference", title: "更新标题" }),
      ref({ id: "d2", mode: "full" }),
    ]);
    expect(result.refs).toEqual([
      { id: "d1", title: "更新标题", mode: "reference" },
      { id: "d2", title: "部署手册", mode: "full" },
    ]);
    expect(result.overflow).toBe(0);

    const capped = mergeDocRefs(
      Array.from({ length: MAX_DOC_REFS_PER_MESSAGE }, (_, i) => ref({ id: `a${i}` })),
      [ref({ id: "overflow" })],
    );
    expect(capped.refs).toHaveLength(MAX_DOC_REFS_PER_MESSAGE);
    expect(capped.overflow).toBe(1);
  });

  it("仅文档消息有默认问题文案", () => {
    expect(DEFAULT_DOC_ONLY_PROMPT.trim().length).toBeGreaterThan(0);
  });
});

describe("文档引用：服务端注入渲染", () => {
  it("整篇带入：注入正文并剥离内联图片 base64", () => {
    const image = `![图示](data:image/png;base64,${"A".repeat(200)})`;
    const result = renderDocRefContext(
      [
        {
          ref: ref({ id: "d1", mode: "full" }),
          doc: doc({ id: "d1", content: `正文开头\n${image}\n正文结尾` }),
        },
      ],
      { supportsTools: true },
    );
    expect(result.injectedFull).toBe(1);
    expect(result.injectedReference).toBe(0);
    expect(result.text).toContain("《部署手册》");
    expect(result.text).toContain("docId=d1");
    expect(result.text).toContain("正文开头");
    expect(result.text).toContain("（附图：图示）");
    expect(result.text).not.toContain("base64");
    expect(result.chars).toBe(result.text.length);
  });

  it("引用检索（支持工具）：只给 docId / 标题 / 摘要，提示调 read_doc，不注入正文", () => {
    const result = renderDocRefContext(
      [
        {
          ref: ref({ id: "d1", mode: "reference" }),
          doc: doc({ id: "d1", content: "只应被工具读取的正文" }),
        },
      ],
      { supportsTools: true },
    );
    expect(result.injectedReference).toBe(1);
    expect(result.injectedFull).toBe(0);
    expect(result.text).toContain("【用户引用的文档】");
    expect(result.text).toContain("read_doc");
    expect(result.text).toContain("docId=d1");
    expect(result.text).toContain("服务部署步骤");
    expect(result.text).not.toContain("只应被工具读取的正文");
  });

  it("无工具模型：引用检索自动降级为整篇注入", () => {
    const result = renderDocRefContext(
      [
        {
          ref: ref({ id: "d1", mode: "reference" }),
          doc: doc({ id: "d1", content: "降级后应出现的正文" }),
        },
      ],
      { supportsTools: false },
    );
    expect(result.injectedReference).toBe(0);
    expect(result.injectedFull).toBe(1);
    expect(result.text).toContain("【用户提供的文档上下文】");
    expect(result.text).toContain("降级后应出现的正文");
    expect(result.text).not.toContain("【用户引用的文档】");
  });

  it("草稿：即使支持工具也整篇注入（read_doc 不返回草稿）", () => {
    const result = renderDocRefContext(
      [
        {
          ref: ref({ id: "d1", mode: "reference" }),
          doc: doc({ id: "d1", inbox: true, content: "草稿正文" }),
        },
      ],
      { supportsTools: true },
    );
    expect(result.injectedReference).toBe(0);
    expect(result.injectedFull).toBe(1);
    expect(result.text).toContain("草稿正文");
    expect(result.text).toContain("草稿");
  });

  it("超出预算：截断正文并明确标注，不静默丢弃", () => {
    const result = renderDocRefContext(
      [
        {
          ref: ref({ id: "d1", mode: "full" }),
          doc: doc({ id: "d1", content: "甲".repeat(200) }),
        },
      ],
      { supportsTools: false, budgetChars: 50 },
    );
    expect(result.text).toContain("《部署手册》");
    expect(result.text).toContain("已截取前 50 字符");
    expect(result.injectedFull).toBe(1);
  });

  it("混合模式：reference 与 full 分别进入两节", () => {
    const result = renderDocRefContext(
      [
        { ref: ref({ id: "d1", mode: "reference" }), doc: doc({ id: "d1" }) },
        {
          ref: ref({ id: "d2", mode: "full", title: "架构说明" }),
          doc: doc({ id: "d2", title: "架构说明", content: "架构正文" }),
        },
      ],
      { supportsTools: true },
    );
    expect(result.injectedReference).toBe(1);
    expect(result.injectedFull).toBe(1);
    expect(result.text).toContain("【用户引用的文档】");
    expect(result.text).toContain("【用户提供的文档上下文】");
    expect(result.text).toContain("架构正文");
  });
});

describe("文档引用：来源与持久化", () => {
  it("用户消息 docRefs 进入来源，去重且忽略 AI 消息", () => {
    const messages: ChatMessage[] = [
      {
        id: "m1",
        role: "user",
        content: DEFAULT_DOC_ONLY_PROMPT,
        createdAt: 100,
        docRefs: [ref({ id: "d1", mode: "full" })],
      },
      {
        id: "m2",
        role: "assistant",
        content: "回答",
        createdAt: 101,
        docRefs: [ref({ id: "a1" })],
      },
      {
        id: "m3",
        role: "user",
        content: "继续",
        createdAt: 102,
        docRefs: [
          ref({ id: "d1", mode: "reference" }),
          ref({ id: "d2", mode: "reference", title: "第二篇" }),
        ],
      },
    ];
    const sources = extractConversationSources(messages).filter(
      (item) => item.kind === "doc",
    );
    expect(sources).toEqual([
      {
        kind: "doc",
        id: "doc:d1",
        messageId: "m1",
        docId: "d1",
        title: "部署手册",
        mode: "full",
        createdAt: 100,
      },
      {
        kind: "doc",
        id: "doc:d2",
        messageId: "m3",
        docId: "d2",
        title: "第二篇",
        mode: "reference",
        createdAt: 102,
      },
    ]);
  });

  it("Message.meta 持久化 docRefs，并与 task 共存、兼容旧数据", () => {
    const message: ChatMessage = {
      id: "m1",
      role: "user",
      content: DEFAULT_DOC_ONLY_PROMPT,
      createdAt: 100,
      docRefs: [ref({ id: "d1", mode: "reference" })],
      task: { id: "t1", kind: "lint_audit", goal: "体检" },
    };
    const written = messageWriteData("c1", message);
    expect(typeof written.meta).toBe("string");
    const parsed = JSON.parse(written.meta as string) as Record<string, unknown>;
    expect(parsed.task).toBeTruthy();
    expect(parsed.docRefs).toEqual([
      { id: "d1", title: "部署手册", mode: "reference" },
    ]);

    const row: MessageRow = {
      id: "m1",
      role: "user",
      content: DEFAULT_DOC_ONLY_PROMPT,
      attachments: null,
      meta: written.meta as string,
      inputTokens: null,
      outputTokens: null,
      done: true,
      aborted: false,
      createdAt: new Date(100),
    };
    const restored = toChatMessage(row);
    expect(restored.docRefs).toEqual([
      { id: "d1", title: "部署手册", mode: "reference" },
    ]);
    expect(restored.task).toMatchObject({ id: "t1" });

    expect(parseDocRefsMeta("not-json")).toBeUndefined();
    expect(parseDocRefsMeta(JSON.stringify({ task: { id: "t1" } }))).toBeUndefined();
  });

  it("无附加状态时 meta 为 null（不回归旧行为）", () => {
    const written = messageWriteData("c1", {
      id: "m1",
      role: "user",
      content: "你好",
      createdAt: 100,
    });
    expect(written.meta).toBeNull();
  });
});

describe("文档引用：跨层接线守卫", () => {
  const route = readFileSync("src/app/api/chat/route.ts", "utf8");
  const stream = readFileSync("src/lib/hooks/use-chat-stream.ts", "utf8");
  const sync = readFileSync("src/lib/hooks/use-conversation-sync.ts", "utf8");
  const mapper = readFileSync("src/lib/db-mappers.ts", "utf8");
  const inputBar = readFileSync("src/components/chat/InputBar.tsx", "utf8");
  const picker = readFileSync("src/components/chat/ChatDocPicker.tsx", "utf8");
  const sidebar = readFileSync("src/components/chat/DocSidebarContent.tsx", "utf8");
  const preview = readFileSync("src/components/chat/DocPreviewPane.tsx", "utf8");
  const bubble = readFileSync("src/components/chat/MessageBubble.tsx", "utf8");
  const panel = readFileSync("src/components/chat/ChatContextPanel.tsx", "utf8");
  const serverLoader = readFileSync("src/lib/chat/doc-ref-context.ts", "utf8");

  it("服务端：按可见性取数、支持无工具降级与网关拒绝降级、打事件", () => {
    expect(serverLoader).toContain("docVisibleWhere");
    expect(serverLoader).toContain("loadVisibility");
    expect(serverLoader).toContain("renderDocRefContext");
    expect(serverLoader).toContain("fallbackText");
    expect(route).toContain("loadDocRefContext");
    expect(route).toContain("normalizeDocRefs");
    expect(route).toContain('logEvent("chat.doc_refs"');
    expect(route).toContain('outcome: "fallback_full"');
    expect(route).toContain("appendSystemSection(messages, injection.text)");
    expect(route).toContain("appendSystemSection(msgs, docFallbackText)");
    expect(route).toContain('gate: "doc-refs"');
  });

  it("客户端发送与持久化：docRefs 进入请求体、同步签名与 Message.meta", () => {
    expect(stream).toContain("docRefs?: ChatDocRef[]");
    expect(stream).toContain("DEFAULT_DOC_ONLY_PROMPT");
    expect(stream).toContain("docRefs: normalizeDocRefs(m.docRefs)");
    expect(sync).toContain("docRefTail");
    expect(sync).toContain("m.docRefs");
    expect(mapper).toContain("parseDocRefsMeta");
    expect(mapper).toContain("meta.docRefs = docRefs");
  });

  it("入口：输入栏「+ → 引用文档」、右栏两个动作、选择器复用文档读模型", () => {
    expect(inputBar).toContain("ChatDocPicker");
    expect(inputBar).toContain("引用文档");
    expect(inputBar).toContain("pendingDocRefs");
    expect(inputBar).toContain("inject.docRef");
    expect(picker).toContain("documentsKey(keyword, \"all\")");
    expect(picker).toContain("fetchDocuments(keyword, signal, \"all\")");
    expect(picker).toContain("整篇");
    expect(picker).toContain("引用");
    expect(sidebar).toContain("emitDocRefAttach");
    // 预览头与整份动作在共享预览组件里（我的文档 / 产出两处复用）。
    expect(preview).toContain("整篇带入");
    expect(preview).toContain("引用检索");
  });

  it("展示：用户气泡芯片与右栏来源都可跳转 /docs/<id>", () => {
    expect(bubble).toContain("message.docRefs");
    expect(bubble).toContain("href={`/docs/${ref.id}`}");
    expect(panel).toContain("item.kind === \"doc\"");
    expect(panel).toContain("href={`/docs/${doc.docId}`}");
    expect(panel).toContain("DOC_REF_MODE_SHORT_LABELS");
  });
});
