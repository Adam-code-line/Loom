/**
 * 统一待处理读模型的纯映射契约（docs/05-对话与Agent/对话与Agent边界收敛方案.md D2/B2）。
 *
 * 只测不碰库的视图函数：提案摘要 / 收件箱草稿摘要。
 */
import {
  summarizeInboxDoc,
  summarizeProposal,
  type WorkInboxDoc,
  type WorkProposal,
} from "../src/lib/agent/work-overview";

import { check } from "./_harness";

const NOW = new Date("2026-12-06T10:00:00Z");
const titleOf = (id: string) => (id === "doc_1" ? "已有文档" : undefined);

function proposal(overrides: Partial<WorkProposal>): WorkProposal {
  return {
    id: "p1",
    taskId: "t1",
    kind: "new_doc",
    targetDocId: null,
    payload: "{}",
    rationale: "因为值得",
    createdAt: NOW,
    status: "pending",
    ...overrides,
  };
}

check(
  "new_doc 提案：标题取新文档标题，摘要取正文纯文本",
  (() => {
    const row = proposal({
      kind: "new_doc",
      payload: JSON.stringify({ title: "新主题页", content: "# 结论\n正文内容" }),
    });
    const item = summarizeProposal(row, titleOf);
    return item.title === "新主题页" && item.detail.includes("结论");
  })(),
);

check(
  "tag_suggestions 提案：摘要显示增删数量",
  (() => {
    const row = proposal({
      kind: "tag_suggestions",
      targetDocId: "doc_1",
      payload: JSON.stringify({ add: ["a", "b"], remove: ["c"] }),
    });
    const item = summarizeProposal(row, titleOf);
    return item.title === "已有文档" && item.detail.includes("+2") && item.detail.includes("-1");
  })(),
);

check(
  "move 提案：目标文档不可见时如实标注",
  (() => {
    const row = proposal({
      kind: "move",
      targetDocId: "doc_missing",
      payload: JSON.stringify({ folderId: null }),
    });
    const item = summarizeProposal(row, titleOf);
    return item.title === "（文档不可见）" && item.detail.includes("移回顶层");
  })(),
);

check(
  "edit_doc 提案：优先用提案里的新标题",
  (() => {
    const row = proposal({
      kind: "edit_doc",
      targetDocId: "doc_1",
      payload: JSON.stringify({ title: "改后的标题", newContent: "正文" }),
    });
    const item = summarizeProposal(row, titleOf);
    return item.title === "改后的标题";
  })(),
);

check(
  "link_suggestions 提案：摘要显示补链数量",
  (() => {
    const row = proposal({
      kind: "link_suggestions",
      targetDocId: "doc_1",
      payload: JSON.stringify({ links: [{ targetTitle: "A", reason: "" }] }),
    });
    const item = summarizeProposal(row, titleOf);
    return item.detail.includes("1 个双链");
  })(),
);

check(
  "收件箱草稿：标题 / 摘要 / 去文档确认链接",
  (() => {
    const doc: WorkInboxDoc = {
      id: "doc_9",
      title: "整理出来的主题页",
      summary: "一段摘要",
      updatedAt: NOW,
      docKind: "synthesis",
      sourceConversationId: null,
      sourceType: null,
      sourceUrl: null,
    };
    const item = summarizeInboxDoc(doc);
    return (
      item.id === "inbox:doc_9" &&
      item.title === "整理出来的主题页" &&
      item.detail === "一段摘要" &&
      item.href === "/docs/doc_9" &&
      item.kindLabel === "主题待转正" &&
      item.sourceKind === "topic"
    );
  })(),
);

check(
  "收件箱草稿：没有摘要时如实说明",
  summarizeInboxDoc({
    id: "doc_10",
    title: "无摘要",
    summary: null,
    updatedAt: NOW,
    docKind: null,
    sourceConversationId: null,
    sourceType: null,
    sourceUrl: null,
  }).detail.includes("尚未生成摘要"),
);

check(
  "收件箱草稿：三类来源各自映射到分组文案（M10）",
  (() => {
    const base: WorkInboxDoc = {
      id: "doc_11",
      title: "草稿",
      summary: null,
      updatedAt: NOW,
      docKind: null,
      sourceConversationId: null,
      sourceType: null,
      sourceUrl: null,
    };
    const labels = [
      summarizeInboxDoc({ ...base, sourceConversationId: "conv_1" }),
      summarizeInboxDoc({ ...base, sourceType: "clip", sourceUrl: "https://e.com/a" }),
      summarizeInboxDoc({ ...base, docKind: "synthesis" }),
    ].map((item) => item.kindLabel);
    return labels.join("/") === "对话草稿/剪藏待读/主题待转正";
  })(),
);
