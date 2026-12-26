/**
 * 知识回流更新流（docs/00-总览与理念/第二大脑能力补全方案.md F1）的纯领域口径：
 * 层级 / 类型 / 文案穷尽映射、导航审计 → 更新流映射、主题页小节级 diff、要点摘要、
 * 「自你上次来」分组。零 IO、零 prisma，verify 可直接测，客户端只 import 类型。
 *
 * 写入侧 IO 在 `updates-record.ts`（recordWikiUpdate / recordContentUpdate），
 * 读模型与游标在 `updates.ts`。
 *
 * 三层粒度（用户拍板的层级顺序）：
 *   index —— 索引级：新建索引 / 主题归位移出 / 索引导语或正文更新；
 *   topic —— 主题页级：新建、编译更新、正文编辑、来源变更；
 *   doc   —— 文档级：新文档入库、正文更新（不进分区门户，只进折叠与摘要带）。
 */

import { diffChangeCount, diffLines } from "@/lib/documents/diff";
import { isIndexDoc, isTopicDoc } from "@/lib/documents/taxonomy";
import { TOPIC_PAGE_SECTIONS } from "@/lib/wiki/lint";

export const WIKI_UPDATE_LEVELS = ["index", "topic", "doc"] as const;
export type WikiUpdateLevel = (typeof WIKI_UPDATE_LEVELS)[number];

/* ---------------------------------- 时间筛选 ---------------------------------- */

const DAY_KEY_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

/** 一天的时间区间（本地时区，左闭右开）。 */
export interface DayRange {
  /** `YYYY-MM-DD`（回显到 URL 与筛选条）。 */
  key: string;
  /** 当日零点毫秒。 */
  start: number;
  /** 次日零点毫秒。 */
  end: number;
}

/** 时间戳 → 本地日期 key（`YYYY-MM-DD`），用于筛选链接与分桶。 */
export function dayKeyOf(timestamp: number): string {
  const date = new Date(timestamp);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${date.getFullYear()}-${month}-${day}`;
}

/**
 * URL 里的 `?day=YYYY-MM-DD` 合法化：格式或日期非法一律返回 null（回落「全部时间」）。
 * 用回读校验挡掉 `2026-02-30` 这类会被 Date 归一化的假日期。
 */
export function parseDayKey(value: unknown): DayRange | null {
  if (typeof value !== "string") return null;
  const match = DAY_KEY_PATTERN.exec(value);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const start = new Date(year, month - 1, day);
  if (
    start.getFullYear() !== year ||
    start.getMonth() !== month - 1 ||
    start.getDate() !== day
  ) {
    return null;
  }
  return {
    key: value,
    start: start.getTime(),
    end: new Date(year, month - 1, day + 1).getTime(),
  };
}

/** 条目是否落在该日区间；未指定日期视为全通过。 */
export function isInDayRange(timestamp: number, range: DayRange | null): boolean {
  if (!range) return true;
  return timestamp >= range.start && timestamp < range.end;
}

export const WIKI_UPDATE_KINDS = [
  "index_created",
  "topic_placed",
  "topic_removed",
  "index_edited",
  "topic_created",
  "topic_compiled",
  "topic_edited",
  "topic_sources_changed",
  "doc_added",
  "doc_edited",
] as const;
export type WikiUpdateKind = (typeof WIKI_UPDATE_KINDS)[number];

/** 类型 → 层级（Record 穷尽：新增类型必须同时声明归属层级）。 */
export const WIKI_UPDATE_KIND_LEVEL: Record<WikiUpdateKind, WikiUpdateLevel> = {
  index_created: "index",
  topic_placed: "index",
  topic_removed: "index",
  index_edited: "index",
  topic_created: "topic",
  topic_compiled: "topic",
  topic_edited: "topic",
  topic_sources_changed: "topic",
  doc_added: "doc",
  doc_edited: "doc",
};

export const WIKI_UPDATE_KIND_LABELS: Record<WikiUpdateKind, string> = {
  index_created: "新建索引",
  topic_placed: "主题归位",
  topic_removed: "移出索引",
  index_edited: "索引更新",
  topic_created: "新建主题页",
  topic_compiled: "编译更新",
  topic_edited: "编辑主题页",
  topic_sources_changed: "来源变更",
  doc_added: "新增文档",
  doc_edited: "更新文档",
};

export const WIKI_UPDATE_LEVEL_LABELS: Record<WikiUpdateLevel, string> = {
  index: "索引",
  topic: "主题页",
  doc: "文档",
};

export const WIKI_UPDATE_KINDS_BY_LEVEL: Record<WikiUpdateLevel, readonly WikiUpdateKind[]> = {
  index: ["index_created", "topic_placed", "topic_removed", "index_edited"],
  topic: ["topic_created", "topic_compiled", "topic_edited", "topic_sources_changed"],
  doc: ["doc_added", "doc_edited"],
};

const KIND_SET: ReadonlySet<string> = new Set(WIKI_UPDATE_KINDS);

export function isWikiUpdateKind(value: unknown): value is WikiUpdateKind {
  return typeof value === "string" && KIND_SET.has(value);
}

export function isWikiUpdateLevel(value: unknown): value is WikiUpdateLevel {
  return value === "index" || value === "topic" || value === "doc";
}

export function levelOfUpdateKind(kind: WikiUpdateKind): WikiUpdateLevel {
  return WIKI_UPDATE_KIND_LEVEL[kind];
}

/* ------------------------------ 来源（via）/ 渠道 ------------------------------ */

export const WIKI_UPDATE_VIAS = [
  "proposal",
  "manual",
  "auto",
  "backfill",
  "auto_merge",
  "auto_undo",
  "intro",
  "agent_tool",
  "restore",
] as const;
export type WikiUpdateVia = (typeof WIKI_UPDATE_VIAS)[number];

const VIA_SET: ReadonlySet<string> = new Set(WIKI_UPDATE_VIAS);

export function isWikiUpdateVia(value: unknown): value is WikiUpdateVia {
  return typeof value === "string" && VIA_SET.has(value);
}

/** 新文档的来源渠道（doc_added / topic_created）。 */
export const WIKI_DOC_CHANNELS = [
  "conversation",
  "manual",
  "import",
  "clip",
  "inbox",
  "proposal",
  "promoted",
] as const;
export type WikiDocChannel = (typeof WIKI_DOC_CHANNELS)[number];

export const WIKI_DOC_CHANNEL_LABELS: Record<WikiDocChannel, string> = {
  conversation: "对话定稿",
  manual: "手动新建",
  import: "Markdown 导入",
  clip: "网页剪藏",
  inbox: "外部投递",
  proposal: "AI 提案",
  promoted: "草稿转正",
};

const CHANNEL_SET: ReadonlySet<string> = new Set(WIKI_DOC_CHANNELS);

export function isWikiDocChannel(value: unknown): value is WikiDocChannel {
  return typeof value === "string" && CHANNEL_SET.has(value);
}

/* --------------------------- 导航审计 → 更新流映射 --------------------------- */

/** 导航写入动作（唯一来源：`WikiIndexChange.action` 与写路径共用）。 */
export const WIKI_INDEX_ACTIONS = [
  "create-index",
  "place",
  "move",
  "remove",
  "reorder",
  "lock",
  "unlock",
  "undo",
] as const;
export type WikiIndexAction = (typeof WIKI_INDEX_ACTIONS)[number];

/** 导航写入来源（唯一来源：`WikiIndexChange.source` 与写路径共用）。 */
export const WIKI_NAV_SOURCES = ["manual", "auto", "backfill", "agent_proposal"] as const;
export type WikiNavSource = (typeof WIKI_NAV_SOURCES)[number];

export const WIKI_NAV_SOURCE_TO_VIA: Record<WikiNavSource, WikiUpdateVia> = {
  manual: "manual",
  auto: "auto",
  backfill: "backfill",
  agent_proposal: "proposal",
};

export interface WikiIndexActionRule {
  topic: WikiUpdateKind | null;
  index: WikiUpdateKind | null;
}

/**
 * 索引结构动作是否进更新流（F1 拍板 #5）：整理类动作（排序 / 锁定 / 解锁 / 撤销）
 * 不进更新流；只保留 create-index、place / move / remove（且目标必须是主题页）。
 */
export const WIKI_INDEX_ACTION_TO_KIND: Record<WikiIndexAction, WikiIndexActionRule> = {
  "create-index": { topic: null, index: "index_created" },
  place: { topic: "topic_placed", index: null },
  move: { topic: "topic_placed", index: null },
  remove: { topic: "topic_removed", index: null },
  reorder: { topic: null, index: null },
  lock: { topic: null, index: null },
  unlock: { topic: null, index: null },
  undo: { topic: null, index: null },
};

/**
 * 把一条 `WikiIndexChange` 映射成更新流类型；不属于更新流的动作返回 null。
 * 目标文档类型必须传入（通过 / 移动 / 移出只有主题页才算更新；索引节点整理不算）。
 */
export function mapIndexChangeKind(
  action: string,
  docKind: string | null | undefined,
): WikiUpdateKind | null {
  if (!(WIKI_INDEX_ACTIONS as readonly string[]).includes(action)) return null;
  const rule = WIKI_INDEX_ACTION_TO_KIND[action as WikiIndexAction];
  if (isTopicDoc({ docKind })) return rule.topic;
  if (isIndexDoc({ docKind })) return rule.index;
  return null;
}

/* --------------------------------- 详情 / 摘要 --------------------------------- */

/** 更新要点。只存结构（小节名 / 来源 id / 渠道），不存正文。 */
export interface WikiUpdateDetail {
  via?: WikiUpdateVia;
  channel?: WikiDocChannel;
  renamed?: boolean;
  contentChanged?: boolean;
  changedSections?: string[];
  addedSections?: string[];
  removedSections?: string[];
  addedSourceIds?: string[];
  removedSourceIds?: string[];
  /** 结构类：变更前后的父索引（读模型用来补分区归属与摘要标题）。 */
  fromParentId?: string | null;
  toParentId?: string | null;
}

function stringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const items = value.filter((item): item is string => typeof item === "string" && item.length > 0);
  return items.length > 0 ? items : undefined;
}

/** 解析库里 `detail` JSON；坏 JSON / 未知字段按空对象降级，不抛错。 */
export function parseWikiUpdateDetail(raw: unknown): WikiUpdateDetail {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const record = value as Record<string, unknown>;
  const detail: WikiUpdateDetail = {};
  if (isWikiUpdateVia(record.via)) detail.via = record.via;
  if (isWikiDocChannel(record.channel)) detail.channel = record.channel;
  if (typeof record.renamed === "boolean") detail.renamed = record.renamed;
  if (typeof record.contentChanged === "boolean") detail.contentChanged = record.contentChanged;
  const changedSections = stringArray(record.changedSections);
  if (changedSections) detail.changedSections = changedSections;
  const addedSections = stringArray(record.addedSections);
  if (addedSections) detail.addedSections = addedSections;
  const removedSections = stringArray(record.removedSections);
  if (removedSections) detail.removedSections = removedSections;
  const addedSourceIds = stringArray(record.addedSourceIds);
  if (addedSourceIds) detail.addedSourceIds = addedSourceIds;
  const removedSourceIds = stringArray(record.removedSourceIds);
  if (removedSourceIds) detail.removedSourceIds = removedSourceIds;
  if (typeof record.fromParentId === "string" || record.fromParentId === null) {
    detail.fromParentId = record.fromParentId;
  }
  if (typeof record.toParentId === "string" || record.toParentId === null) {
    detail.toParentId = record.toParentId;
  }
  return detail;
}

export interface WikiUpdateSummaryContext {
  /** 结构类：目标父索引标题（新位置）。 */
  parentTitle?: string | null;
  /** 结构类：原父索引标题（移动 / 移出前）。 */
  fromParentTitle?: string | null;
}

function formatSectionChanges(detail: WikiUpdateDetail): string[] {
  const parts: string[] = [];
  if (detail.changedSections?.length) parts.push(`${detail.changedSections.join("、")} 有改动`);
  if (detail.addedSections?.length) parts.push(`新增 ${detail.addedSections.join("、")}`);
  if (detail.removedSections?.length) parts.push(`删除 ${detail.removedSections.join("、")}`);
  if (detail.renamed) parts.push("标题更新");
  return parts;
}

function formatSourceChanges(detail: WikiUpdateDetail): string {
  const added = detail.addedSourceIds?.length ?? 0;
  const removed = detail.removedSourceIds?.length ?? 0;
  if (added > 0 && removed > 0) return `来源 +${added} -${removed}`;
  if (added > 0) return `来源 +${added}`;
  if (removed > 0) return `来源 -${removed}`;
  return "";
}

function joinParts(...groups: Array<string | string[] | null | undefined>): string {
  const flat: string[] = [];
  for (const group of groups) {
    if (!group) continue;
    if (Array.isArray(group)) {
      for (const item of group) if (item) flat.push(item);
    } else {
      flat.push(group);
    }
  }
  return flat.join(" · ");
}

function summaryForKind(
  kind: WikiUpdateKind,
  detail: WikiUpdateDetail,
  ctx: WikiUpdateSummaryContext,
): string {
  switch (kind) {
    case "index_created":
      return ctx.parentTitle ? `归入《${ctx.parentTitle}》` : "创建根索引";
    case "topic_placed": {
      const dest = ctx.parentTitle ? `《${ctx.parentTitle}》` : "索引";
      const prefix =
        detail.via === "proposal"
          ? "提案归入"
          : detail.via === "auto" || detail.via === "backfill"
            ? "自动归入"
            : "归入";
      if (
        detail.fromParentId &&
        ctx.fromParentTitle &&
        ctx.fromParentTitle !== ctx.parentTitle
      ) {
        return `${prefix === "归入" ? "移动" : prefix}：从《${ctx.fromParentTitle}》移到${dest}`;
      }
      return `${prefix}${dest}`;
    }
    case "topic_removed":
      return ctx.fromParentTitle ? `原属《${ctx.fromParentTitle}》` : "";
    case "index_edited":
      return joinParts(
        detail.via === "intro" ? "导语已更新" : detail.contentChanged === false ? "" : "正文已更新",
        detail.renamed ? "标题更新" : null,
      );
    case "topic_created":
      return detail.via === "proposal" ? "AI 提案" : detail.channel === "promoted" ? "草稿转正" : "";
    case "topic_compiled":
    case "topic_edited":
      return joinParts(formatSectionChanges(detail), formatSourceChanges(detail)) || "内容已更新";
    case "topic_sources_changed": {
      const added = detail.addedSourceIds?.length ?? 0;
      const removed = detail.removedSourceIds?.length ?? 0;
      if (detail.via === "auto_merge") {
        return joinParts(
          added > 0 ? `自动并入 ${added} 篇来源` : null,
          removed > 0 ? `移除 ${removed} 篇` : null,
        );
      }
      if (detail.via === "auto_undo") return `撤销自动并入 ${removed} 篇来源`;
      return joinParts(detail.via === "proposal" ? "提案更新来源" : null, formatSourceChanges(detail));
    }
    case "doc_added":
      return detail.channel ? WIKI_DOC_CHANNEL_LABELS[detail.channel] : "";
    case "doc_edited":
      return detail.via === "proposal"
        ? "AI 提案"
        : detail.via === "agent_tool"
          ? "对话整理"
          : detail.via === "restore"
            ? "版本回滚"
            : "";
  }
}

/** 一条更新的要点摘要（不含标题；空串表示只剩类型标签可展示）。 */
export function summarizeWikiUpdate(
  kind: WikiUpdateKind,
  detail: WikiUpdateDetail = {},
  ctx: WikiUpdateSummaryContext = {},
): string {
  return summaryForKind(kind, detail, ctx);
}

/** 展示行：「类型标签 · 要点」（要点为空时只留类型标签）。 */
export function formatWikiUpdateLine(kind: WikiUpdateKind, summary: string): string {
  return summary ? `${WIKI_UPDATE_KIND_LABELS[kind]} · ${summary}` : WIKI_UPDATE_KIND_LABELS[kind];
}

/* ------------------------------- 主题页小节 diff ------------------------------- */

export const TOPIC_PREAMBLE_SECTION = "导语";

/** 小节展示顺序：导语 → 必备四节（lint 同一来源）→ 其他自定义小节按出现顺序。 */
const PREFERRED_SECTION_ORDER: readonly string[] = [
  TOPIC_PREAMBLE_SECTION,
  ...TOPIC_PAGE_SECTIONS.map((heading) => heading.replace(/^##\s+/, "")),
];

export interface TopicSection {
  name: string;
  body: string;
}

/**
 * 按 `## ` 小节标题切分主题页正文；代码围栏里的 `## ` 不算标题。
 * 第一个 `## ` 之前的内容归入「导语」，并去掉首行 H1（标题字段单独比较，避免重复计）。
 * 空小节不返回（只有标题没有正文不算实质内容）。
 */
export function parseTopicSections(content: string): TopicSection[] {
  const lines = content.replace(/\r\n/g, "\n").split("\n");
  const sections: Array<{ name: string; body: string[] }> = [];
  let current: { name: string; body: string[] } = { name: TOPIC_PREAMBLE_SECTION, body: [] };
  let inFence = false;
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      current.body.push(line);
      continue;
    }
    if (!inFence) {
      const heading = /^##\s+(.+?)\s*$/.exec(line);
      if (heading) {
        sections.push(current);
        current = { name: heading[1].trim(), body: [] };
        continue;
      }
    }
    current.body.push(line);
  }
  sections.push(current);

  const out: TopicSection[] = [];
  for (let i = 0; i < sections.length; i += 1) {
    const section = sections[i];
    let body = section.body.join("\n").trim();
    if (section.name === TOPIC_PREAMBLE_SECTION) {
      const stripped = body.replace(/^#\s+.+(\n|$)/, "").trim();
      body = stripped;
    }
    if (!body) continue;
    out.push({ name: section.name, body });
  }
  return out;
}

export interface TopicSectionDiff {
  changedSections: string[];
  addedSections: string[];
  removedSections: string[];
}

function orderSectionNames(names: Iterable<string>): string[] {
  const unique = [...new Set(names)];
  const rank = (name: string): number => {
    const index = PREFERRED_SECTION_ORDER.indexOf(name);
    return index === -1 ? PREFERRED_SECTION_ORDER.length : index;
  };
  return unique
    .map((name, index) => ({ name, index }))
    .sort((a, b) => rank(a.name) - rank(b.name) || a.index - b.index)
    .map((item) => item.name);
}

function sectionChanged(before: string, after: string): boolean {
  return diffChangeCount(diffLines(before, after)) > 0;
}

/**
 * 主题页小节级 diff：只回答「哪些小节变了 / 新增了 / 删除了」，
 * 小节内是否实质变化复用 `diffLines`（行级），不再造第二套比较。
 */
export function diffTopicContent(before: string, after: string): TopicSectionDiff {
  const beforeSections = new Map(parseTopicSections(before).map((s) => [s.name, s.body]));
  const afterSections = new Map(parseTopicSections(after).map((s) => [s.name, s.body]));
  const changed: string[] = [];
  const added: string[] = [];
  const removed: string[] = [];
  for (const [name, body] of afterSections) {
    const prev = beforeSections.get(name);
    if (prev === undefined) added.push(name);
    else if (sectionChanged(prev, body)) changed.push(name);
  }
  for (const name of beforeSections.keys()) {
    if (!afterSections.has(name)) removed.push(name);
  }
  return {
    changedSections: orderSectionNames(changed),
    addedSections: orderSectionNames(added),
    removedSections: orderSectionNames(removed),
  };
}

export interface SourceIdsDiff {
  addedSourceIds: string[];
  removedSourceIds: string[];
}

/** 来源声明集合差（保序、去重、忽略空白项）。 */
export function diffSourceIds(
  before: readonly string[],
  after: readonly string[],
): SourceIdsDiff {
  const beforeSet = new Set(before.map((id) => id.trim()).filter(Boolean));
  const afterSet = new Set(after.map((id) => id.trim()).filter(Boolean));
  return {
    addedSourceIds: [...afterSet].filter((id) => !beforeSet.has(id)),
    removedSourceIds: [...beforeSet].filter((id) => !afterSet.has(id)),
  };
}

export interface TopicUpdateSnapshot {
  title: string;
  content: string;
  sourceDocIds: readonly string[];
}

export interface BuildTopicUpdateDetailInput {
  before: TopicUpdateSnapshot;
  after: TopicUpdateSnapshot;
  via: WikiUpdateVia;
}

/**
 * 主题页内容更新的要点：小节 diff + 来源 diff + 是否改名。
 * 没有实质变化（只有空白差异）返回 null，调用方不写更新日志。
 */
export function buildTopicUpdateDetail(
  input: BuildTopicUpdateDetailInput,
): WikiUpdateDetail | null {
  const sections = diffTopicContent(input.before.content, input.after.content);
  const sources = diffSourceIds(input.before.sourceDocIds, input.after.sourceDocIds);
  const renamed = input.before.title.trim() !== input.after.title.trim();
  const changed =
    renamed ||
    sections.changedSections.length > 0 ||
    sections.addedSections.length > 0 ||
    sections.removedSections.length > 0 ||
    sources.addedSourceIds.length > 0 ||
    sources.removedSourceIds.length > 0;
  if (!changed) return null;
  const detail: WikiUpdateDetail = { via: input.via, renamed };
  if (sections.changedSections.length) detail.changedSections = sections.changedSections;
  if (sections.addedSections.length) detail.addedSections = sections.addedSections;
  if (sections.removedSections.length) detail.removedSections = sections.removedSections;
  if (sources.addedSourceIds.length) detail.addedSourceIds = sources.addedSourceIds;
  if (sources.removedSourceIds.length) detail.removedSourceIds = sources.removedSourceIds;
  return detail;
}

/* ------------------------------ 合并（同页聚合） ------------------------------ */

function unionStrings(a: readonly string[] | undefined, b: readonly string[] | undefined): string[] | undefined {
  const out: string[] = [];
  for (const item of [...(a ?? []), ...(b ?? [])]) {
    if (item && !out.includes(item)) out.push(item);
  }
  return out.length > 0 ? out : undefined;
}

/**
 * 同页窗口内多条同类更新的要点合并（取最新 + 要点并集）。
 * 小节 / 来源 id 列表去重并集；via / channel / renamed 等取最新。
 */
export function mergeWikiUpdateDetail(
  previous: WikiUpdateDetail,
  next: WikiUpdateDetail,
): WikiUpdateDetail {
  const merged: WikiUpdateDetail = { ...previous, ...next };
  const changedSections = unionStrings(previous.changedSections, next.changedSections);
  const addedSections = unionStrings(previous.addedSections, next.addedSections);
  const removedSections = unionStrings(previous.removedSections, next.removedSections);
  const addedSourceIds = unionStrings(previous.addedSourceIds, next.addedSourceIds);
  const removedSourceIds = unionStrings(previous.removedSourceIds, next.removedSourceIds);
  if (changedSections) merged.changedSections = changedSections;
  else delete merged.changedSections;
  if (addedSections) merged.addedSections = addedSections;
  else delete merged.addedSections;
  if (removedSections) merged.removedSections = removedSections;
  else delete merged.removedSections;
  if (addedSourceIds) merged.addedSourceIds = addedSourceIds;
  else delete merged.addedSourceIds;
  if (removedSourceIds) merged.removedSourceIds = removedSourceIds;
  else delete merged.removedSourceIds;
  if (previous.renamed || next.renamed) merged.renamed = true;
  if (previous.contentChanged || next.contentChanged) merged.contentChanged = true;
  return merged;
}

/* ---------------------------------- 读模型条目 ---------------------------------- */

export interface WikiUpdateEntry {
  /** 读模型条目 id（日志行 `u:…` / 审计映射 `c:…`）。 */
  id: string;
  level: WikiUpdateLevel;
  kind: WikiUpdateKind;
  kindLabel: string;
  /** 被更新的目标文档 id（主题级 = 主题页 id；索引级的结构条目 = 被归位/移出的主题页 id）。 */
  documentId: string;
  title: string;
  /** 文档级：所属主题（若有）；主题 / 索引级为 null。 */
  topicId: string | null;
  topicTitle: string | null;
  /** 当前分区归属（根索引 id）；未归入任何索引为 null。 */
  sectionId: string | null;
  sectionTitle: string | null;
  categoryKey: string | null;
  categoryName: string | null;
  detail: WikiUpdateDetail;
  summary: string;
  actorId: string | null;
  createdAt: number;
  /** 目标文档仍存在且属于当前 owner（否则不提供链接）。 */
  available: boolean;
  /** 文档级：所属主题当前处于「来源有更新（stale）」状态。 */
  sourceStale: boolean;
}

/** 更新条目的目标地址；已删除 / 不可见的文档返回 null（不渲染死链）。 */
export function updateEntryHref(
  entry: Pick<WikiUpdateEntry, "documentId" | "available">,
): string | null {
  return entry.available ? `/docs/${entry.documentId}` : null;
}

export interface WikiUpdateCounts {
  index: number;
  topic: number;
  doc: number;
  total: number;
  /** 扫描上限触发：实际条数可能更多。 */
  truncated: boolean;
  latestAt: number | null;
}

export function emptyWikiUpdateCounts(): WikiUpdateCounts {
  return { index: 0, topic: 0, doc: 0, total: 0, truncated: false, latestAt: null };
}

/** 把（已按时间倒序的）更新折叠成各层计数；供铃铛摘要与「自你上次来」标题用。 */
export function summarizeUpdateCounts(
  rows: ReadonlyArray<{ level: WikiUpdateLevel; createdAt: number }>,
  truncated = false,
): WikiUpdateCounts {
  const counts = emptyWikiUpdateCounts();
  counts.truncated = truncated;
  for (const row of rows) {
    counts[row.level] += 1;
    counts.total += 1;
    if (counts.latestAt === null || row.createdAt > counts.latestAt) {
      counts.latestAt = row.createdAt;
    }
  }
  return counts;
}

/** 「2 项索引变动、5 个主题页更新、3 篇文档更新」（0 项省略；全 0 返回空串）。 */
export function describeWikiUpdateCounts(counts: WikiUpdateCounts): string {
  const parts: string[] = [];
  if (counts.index > 0) parts.push(`${counts.index} 项索引变动`);
  if (counts.topic > 0) parts.push(`${counts.topic} 个主题页更新`);
  if (counts.doc > 0) parts.push(`${counts.doc} 篇文档更新`);
  if (parts.length === 0) return "";
  return counts.truncated ? `至少 ${parts.join("、")}` : parts.join("、");
}

export const WIKI_SINCE_LIMITS = {
  index: 12,
  topics: 30,
  docs: 30,
} as const;

export interface WikiSinceLastVisit {
  total: number;
  index: WikiUpdateEntry[];
  topics: WikiUpdateEntry[];
  docs: WikiUpdateEntry[];
  latestAt: number | null;
  /** 列表超过各层上限被截断（total 仍为已扫描命中数）。 */
  truncated: boolean;
  /** 各层级计数：按扫描到的全部条目统计，不受分组上限裁剪；truncated 表示扫描上限触发。 */
  counts: WikiUpdateCounts;
}

/** 「自你上次来」分组：按层级拆分并封顶（索引 → 主题页 → 文档）。 */
export function groupSinceLastVisit(
  entries: readonly WikiUpdateEntry[],
  limits: { index: number; topics: number; docs: number } = WIKI_SINCE_LIMITS,
): WikiSinceLastVisit {
  const sorted = [...entries].sort((a, b) => b.createdAt - a.createdAt);
  const counts = summarizeUpdateCounts(sorted);
  const buckets: Record<WikiUpdateLevel, WikiUpdateEntry[]> = { index: [], topic: [], doc: [] };
  for (const entry of sorted) {
    buckets[entry.level].push(entry);
  }
  let truncated = false;
  const cap = (list: WikiUpdateEntry[], limit: number): WikiUpdateEntry[] => {
    if (list.length <= limit) return list;
    truncated = true;
    return list.slice(0, limit);
  };
  return {
    total: sorted.length,
    index: cap(buckets.index, limits.index),
    topics: cap(buckets.topic, limits.topics),
    docs: cap(buckets.doc, limits.docs),
    latestAt: counts.latestAt,
    truncated,
    counts,
  };
}
