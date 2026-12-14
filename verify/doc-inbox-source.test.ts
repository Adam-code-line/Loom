/**
 * 收件箱来源分类契约（主流程审查 M10）。
 *
 * 判定与文案唯一来源在 `documents/taxonomy`：页面分组与工作台计数
 * 必须消费同一份函数，新增来源类型必须同时补文案（Record<Union>）。
 */
import {
  countInboxByKind,
  inboxSourceKind,
  INBOX_SOURCE_KINDS,
  INBOX_SOURCE_LABELS,
} from "../src/lib/documents/taxonomy";

import { check } from "./_harness";

check(
  "主题页草稿优先：即使带 sourceConversationId 也算主题待转正",
  inboxSourceKind({
    docKind: "synthesis",
    sourceConversationId: "conv_1",
    sourceType: null,
    sourceUrl: null,
  }) === "topic",
);

check(
  "会话沉淀：有 sourceConversationId 归对话草稿",
  inboxSourceKind({
    docKind: null,
    sourceConversationId: "conv_1",
    sourceType: null,
    sourceUrl: null,
  }) === "conversation",
);

check(
  "外部引入：sourceType 或仅有 sourceUrl 都归剪藏待读",
  inboxSourceKind({ docKind: "note", sourceType: "clip", sourceUrl: null }) === "clip" &&
    inboxSourceKind({ docKind: null, sourceType: null, sourceUrl: "https://e.com/a" }) ===
      "clip",
);

check(
  "兜底：三个来源字段都没有时归其他草稿",
  inboxSourceKind({
    docKind: null,
    sourceConversationId: null,
    sourceType: null,
    sourceUrl: null,
  }) === "other",
);

check(
  "文案穷尽：每种来源都有非空中文标签，且键集合与 INBOX_SOURCE_KINDS 一致",
  (() => {
    const labeled = INBOX_SOURCE_KINDS.filter(
      (kind) => (INBOX_SOURCE_LABELS[kind] ?? "").trim().length > 0,
    );
    const keys = Object.keys(INBOX_SOURCE_LABELS).sort().join(",");
    return labeled.length === INBOX_SOURCE_KINDS.length && keys === [...INBOX_SOURCE_KINDS].sort().join(",");
  })(),
);

check(
  "分组计数：与判定同源聚合，空集返回四类全零",
  (() => {
    const counts = countInboxByKind([
      { docKind: null, sourceConversationId: "c1", sourceType: null, sourceUrl: null, count: 2 },
      { docKind: null, sourceType: "clip", sourceUrl: null, count: 1 },
      { docKind: "synthesis", sourceConversationId: null, sourceType: null, sourceUrl: null, count: 3 },
      { docKind: null, sourceConversationId: null, sourceType: null, sourceUrl: null, count: 4 },
    ]);
    const empty = countInboxByKind([]);
    return (
      counts.conversation === 2 &&
      counts.clip === 1 &&
      counts.topic === 3 &&
      counts.other === 4 &&
      INBOX_SOURCE_KINDS.every((kind) => empty[kind] === 0)
    );
  })(),
);
