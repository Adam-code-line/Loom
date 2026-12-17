/**
 * 文档列表按类型分组（裸库默认骨架：没建目录时回答"我有哪些知识"，而不是时间流水）。
 *
 * 纯函数：组序固定（编译知识 → 简报 → 语义五类 → 未分类），空组不出现，
 * 组内保持传入顺序（调用方已按更新时间排好）。
 * 简报判定走 `isBriefDoc`（标题/标签兜底历史数据），与 taxonomy 同一口径。
 */
import {
  DOC_KIND_LABELS,
  DOC_KINDS,
  TOPIC_DOC_KIND,
  INDEX_DOC_KIND,
  isBriefDoc,
  type DocClassificationLike,
} from "@/lib/documents/taxonomy";

export interface DocKindGroup<T> {
  key: string;
  label: string;
  docs: T[];
}

/** 展示顺序：知识价值优先——主题页 / 索引页 / 简报在前，未分类兜底。 */
const GROUP_ORDER: Array<(typeof DOC_KINDS)[number] | ""> = [
  TOPIC_DOC_KIND,
  INDEX_DOC_KIND,
  "brief",
  "analysis",
  "plan",
  "reference",
  "session",
  "note",
  "",
];

function kindKeyOf(doc: DocClassificationLike): (typeof DOC_KINDS)[number] | "" {
  if (isBriefDoc(doc)) return "brief";
  const kind = doc.docKind ?? "";
  return (DOC_KINDS as readonly string[]).includes(kind)
    ? (kind as (typeof DOC_KINDS)[number])
    : "";
}

export function groupDocsByKind<T extends DocClassificationLike>(docs: T[]): DocKindGroup<T>[] {
  const groups = new Map<string, DocKindGroup<T>>();
  for (const doc of docs) {
    const key = kindKeyOf(doc);
    const group = groups.get(key) ?? { key, label: DOC_KIND_LABELS[key], docs: [] };
    group.docs.push(doc);
    groups.set(key, group);
  }
  return GROUP_ORDER.filter((key) => groups.has(key)).map((key) => groups.get(key)!);
}