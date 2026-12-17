/**
 * F2 待裁决（docs/00-总览与理念/第二大脑能力补全方案.md F2；2026-12-17 按方案 A 简化）。
 *
 * 只收作者显式留下的两类未决：「## 待确认」小节条目与正文行内 `> ⚠ … 待确认` 标记；
 * 疑似矛盾不进入队列，只留在体检报告（lint.ts）。
 * 一篇文档聚合成一张卡片，整篇一次记录（每篇最多展示 ADJUDICATION_SHOWN_PER_DOC 条原文）。
 *
 * 纯函数层：不 import Prisma / node:crypto，客户端与测试可直接使用。
 */

export const ADJUDICATION_KINDS = ["pending", "marker"] as const;
export type AdjudicationKind = (typeof ADJUDICATION_KINDS)[number];

export const ADJUDICATION_KIND_LABELS: Record<AdjudicationKind, string> = {
  pending: "待确认条目",
  marker: "正文待确认标记",
};

export const ADJUDICATION_DECISIONS = ["resolved", "neither"] as const;
export type AdjudicationDecision = (typeof ADJUDICATION_DECISIONS)[number];

export const ADJUDICATION_DECISION_LABELS: Record<AdjudicationDecision, string> = {
  resolved: "都已核实，保留现状",
  neither: "需更正，写一句正确说法",
};

export const ADJUDICATION_NOTE_MAX = 500;
export const ADJUDICATION_EXCERPT_MAX = 280;
export const ADJUDICATION_GOAL_MAX = 2000;

/** 每篇文档最多解析的条目数（防超长页面拖垮扫描）。 */
export const MAX_ITEMS_PER_DOC = 30;
/** 待裁决卡片每篇最多展示的原文条数；整篇未决条目仍一次记录。 */
export const ADJUDICATION_SHOWN_PER_DOC = 3;
/** 超过这些天没有更新的文档收进「更早」折叠区。 */
export const ADJUDICATION_RECENT_DAYS = 30;

const KEY_TEXT_CAP = 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export interface AdjudicationEntry {
  /** 单条去重 key；裁决时整篇的未决条目各自落一条记录。 */
  key: string;
  kind: AdjudicationKind;
  excerpt: string;
  detail: string;
}

export interface AdjudicationTopicRef {
  id: string;
  title: string;
}

export interface AdjudicationDoc {
  docId: string;
  docTitle: string;
  /** 该文档全部未决条目（解析上限内）；展示时只取前 ADJUDICATION_SHOWN_PER_DOC 条。 */
  entries: AdjudicationEntry[];
  topics: AdjudicationTopicRef[];
}

export interface LoadedAdjudicationDoc extends AdjudicationDoc {
  /** 当前用户对来源文档有编辑权限：可显示「让 AI 起草提案」与直接编辑入口。 */
  editable: boolean;
  /** 文档最近一次更新早于 ADJUDICATION_RECENT_DAYS，页面折叠到「更早」。 */
  older: boolean;
}

export interface ParsedPendingNote {
  key: string;
  excerpt: string;
}

export interface ParsedConflictMarker {
  key: string;
  excerpt: string;
  detail: string;
}

export type AdjudicationValidation =
  | { ok: true; decision: AdjudicationDecision; note: string }
  | { ok: false; error: string };

export function isAdjudicationDecision(value: unknown): value is AdjudicationDecision {
  return (
    typeof value === "string" &&
    (ADJUDICATION_DECISIONS as readonly string[]).includes(value)
  );
}

export function decisionLabel(decision: AdjudicationDecision): string {
  return ADJUDICATION_DECISION_LABELS[decision];
}

export function decisionHint(decision: AdjudicationDecision): string {
  switch (decision) {
    case "resolved":
      return "本篇待确认都已核实无误，保留现状，不再追问";
    case "neither":
      return "这篇有待确认内容不准确，写一句正确说法";
    default: {
      const exhaustive: never = decision;
      return exhaustive;
    }
  }
}

export function decisionNeedsNote(decision: AdjudicationDecision): boolean {
  return decision === "neither";
}

export function isOlderAdjudicationDoc(updatedAt: number, now: number): boolean {
  return now - updatedAt > ADJUDICATION_RECENT_DAYS * DAY_MS;
}

function normalizeText(input: string, cap = KEY_TEXT_CAP): string {
  return input.replace(/\s+/g, " ").trim().slice(0, cap);
}

export function clampExcerpt(input: string, max = ADJUDICATION_EXCERPT_MAX): string {
  const text = normalizeText(input, max + 1);
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
}

/** 本地确定性 64bit 哈希（FNV-1a 变体），不依赖 node:crypto，客户端可用。 */
function stableHash(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < input.length; i += 1) {
    const code = input.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ code, 0x85ebca6b);
  }
  h1 >>>= 0;
  h2 >>>= 0;
  return `${h1.toString(16).padStart(8, "0")}${h2.toString(16).padStart(8, "0")}`;
}

export function pendingAdjudicationKey(docId: string, line: string): string {
  return `pending:${docId}:${stableHash(normalizeText(line))}`;
}

export function markerAdjudicationKey(
  docId: string,
  excerpt: string,
  marker: string,
): string {
  return `marker:${docId}:${stableHash(`${normalizeText(excerpt)}\u0000${normalizeText(marker)}`)}`;
}

const FENCE_LINE_RE = /^(?:```|~~~)/;
const SECTION_HEADING_RE = /^##\s+/;
const PENDING_HEADING_RE = /^##\s+待确认\s*$/;

/**
 * 按行切出「## 待确认」小节：围栏内的 `## 待确认` 与小节内围栏块都不算正文。
 * `outside` 去掉了待确认小节与所有围栏块，供行内标记配对（避免把代码当上下文）。
 */
function scanPendingSection(content: string): { outside: string; pending: string[] } {
  const outside: string[] = [];
  const pending: string[] = [];
  let inFence = false;
  let inPending = false;
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    const isFence = FENCE_LINE_RE.test(trimmed);
    if (inPending) {
      if (isFence) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (SECTION_HEADING_RE.test(trimmed)) {
        inPending = false;
        outside.push(line);
        continue;
      }
      pending.push(line);
      continue;
    }
    if (isFence) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    if (PENDING_HEADING_RE.test(trimmed)) {
      inPending = true;
      continue;
    }
    outside.push(line);
  }
  return { outside: outside.join("\n"), pending };
}

const PENDING_PLACEHOLDER =
  /^(?:无|暂无|暂无待确认|暂无待确认项|无待确认项?|无明显矛盾|无待确认内容|没有待确认(?:项|内容)?|（无）|\(无\)|—|-|–|\.{3}|…)[。.！!]?$/;

const PENDING_WIKI_LINK_ONLY_RE = /^\[\[[^\]]+\]\][\s,，、;；。.]*$/;
const PENDING_MD_LINK_ONLY_RE = /^\[[^\]]*\]\([^)]*\)[\s,，、;；。.]*$/;
const PENDING_URL_ONLY_RE = /^<?https?:\/\/\S+>?$/;
const PENDING_ID_ONLY_RE =
  /^(?:(?:doc|topic|conv|msg|task|user|share|file)_[A-Za-z0-9]+|[a-z0-9]{20,})$/;

/** 围栏外的非条目行：裸链接、JSON/表格残片、孤立符号、纯 id 都不算待确认。 */
function isStrayPendingLine(line: string): boolean {
  const text = line.trim();
  if (!text) return true;
  if (/^(?:#{1,6}\s|\||[{}\[\]]|```|~~~)/.test(text)) return true;
  if (/^[>\"'*,.;:\-_=+~`]+$/.test(text)) return true;
  if (PENDING_WIKI_LINK_ONLY_RE.test(text)) return true;
  if (PENDING_MD_LINK_ONLY_RE.test(text)) return true;
  if (PENDING_URL_ONLY_RE.test(text)) return true;
  if (PENDING_ID_ONLY_RE.test(text)) return true;
  return !/[A-Za-z\u4e00-\u9fa5]/.test(text);
}

/** 解析「## 待确认」小节里的逐条说明，跳过“暂无”等占位行与围栏块。 */
export function parsePendingNotes(docId: string, content: string): ParsedPendingNote[] {
  const { pending } = scanPendingSection(content);
  const bullets: string[] = [];
  const prose: string[] = [];
  for (const raw of pending) {
    const line = raw.trim().replace(/^(?:>\s*)+/, "");
    if (!line) continue;
    const bullet = /^(?:[-*+]|\d+[.)、])\s+(.*)$/.exec(line);
    if (bullet) {
      const body = bullet[1].trim();
      if (!body || PENDING_PLACEHOLDER.test(body) || isStrayPendingLine(body)) continue;
      bullets.push(body);
      continue;
    }
    if (PENDING_PLACEHOLDER.test(line) || isStrayPendingLine(line)) continue;
    prose.push(line);
  }
  const entries = bullets.length > 0 ? bullets : prose;
  return entries.slice(0, MAX_ITEMS_PER_DOC).map((line) => ({
    key: pendingAdjudicationKey(docId, line),
    excerpt: clampExcerpt(line),
  }));
}

const INLINE_MARKER_RE = /^>\s*⚠\uFE0F?\s*.*待确认/;

/** 解析正文里 `conflictMarker()` 写入的行内标记，并配对它的上一段正文。 */
export function parseConflictMarkers(
  docId: string,
  content: string,
): ParsedConflictMarker[] {
  const scan = scanPendingSection(content).outside;
  const blocks = scan
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean);
  const out: ParsedConflictMarker[] = [];
  for (let i = 0; i < blocks.length; i += 1) {
    const block = blocks[i];
    if (!INLINE_MARKER_RE.test(block)) continue;
    const detail = normalizeText(
      block
        .split(/\r?\n/)
        .map((line) => line.replace(/^>\s?/, "").trim())
        .join(" ")
        .replace(/^⚠\uFE0F?\s*/, ""),
      ADJUDICATION_EXCERPT_MAX,
    );
    const previous = i > 0 ? blocks[i - 1] : "";
    const excerpt = clampExcerpt(previous || detail);
    out.push({
      key: markerAdjudicationKey(docId, excerpt, block),
      excerpt,
      detail,
    });
    if (out.length >= MAX_ITEMS_PER_DOC) break;
  }
  return out;
}

export function validateAdjudicationDecision(
  decision: unknown,
  note: unknown,
): AdjudicationValidation {
  if (!isAdjudicationDecision(decision)) {
    return { ok: false, error: "裁决选项无效" };
  }
  if (note !== undefined && note !== null && typeof note !== "string") {
    return { ok: false, error: "补充说明必须是文本" };
  }
  const trimmed = typeof note === "string" ? note.trim() : "";
  if (trimmed.length > ADJUDICATION_NOTE_MAX) {
    return { ok: false, error: `补充说明最多 ${ADJUDICATION_NOTE_MAX} 字` };
  }
  if (decisionNeedsNote(decision) && !trimmed) {
    return { ok: false, error: "请写一句正确说法" };
  }
  return { ok: true, decision, note: trimmed };
}

function short(input: string, max: number): string {
  const text = normalizeText(input, max + 1);
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function docRef(docId: string, title: string): string {
  return `《${short(title, 60)}》（docId=${docId}）`;
}

/**
 * 组装一个 `custom` 任务目标：只允许调用 `propose_edit` 产出待签收提案。
 * 目标 ≤ 2000 字，避免 createAgentTask 校验失败。
 */
export function buildAdjudicationDraftGoal(
  doc: AdjudicationDoc,
  decision: AdjudicationDecision,
  note: string,
): string {
  const safeNote = short(note, ADJUDICATION_NOTE_MAX);
  const lines: string[] = [
    "用户在「待裁决」清单中给出一篇文档的待确认条目作出裁决，请按这个裁决起草文档修改提案。",
    "硬性要求：只能调用 propose_edit 产出待签收提案，绝对不能直接修改文档（签收前任何正文都不得变化）。修改前先用 read_doc mode=full 读完整正文，newContent 必须是修改后的完整正文；至少提出一条能落实裁决的提案，并在 finish_task 中列出 proposalIds。",
    `来源文档：${docRef(doc.docId, doc.docTitle)}。`,
  ];

  const shown = doc.entries.slice(0, 5);
  if (shown.length > 0) {
    lines.push("待确认内容：");
    for (const entry of shown) {
      const label = ADJUDICATION_KIND_LABELS[entry.kind];
      const detail =
        entry.kind === "marker" && entry.detail
          ? `（标记：${short(entry.detail, 80)}）`
          : "";
      lines.push(`- [${label}] ${short(entry.excerpt, 120)}${detail}`);
    }
    if (doc.entries.length > shown.length) {
      lines.push(`（另有 ${doc.entries.length - shown.length} 条同篇待确认，请一并处理。）`);
    }
  } else {
    lines.push("这篇没有可引用的原文摘录，请以用户说明为准。");
  }

  if (decision === "resolved") {
    lines.push("用户裁决：都已核实，保留现状。无需修改正文。");
  } else {
    lines.push(
      `用户裁决：需更正，写一句正确说法。正确说法：${safeNote}。请修订 ${docRef(doc.docId, doc.docTitle)} 的对应段落，使其与正确说法一致，并移除已解决的「待确认」小节条目或 ⚠ 待确认标记。`,
    );
  }

  if (doc.topics.length > 0) {
    const refs = doc.topics
      .slice(0, 5)
      .map((t) => docRef(t.id, t.title))
      .join("、");
    lines.push(
      `如果同一待确认也出现在所属主题页 ${refs} 的「## 待确认」或正文中，请一并按裁决修订（同样走 propose_edit）。`,
    );
  }
  lines.push("保留原有 [[双链]] 与代码/围栏块；只改与裁决相关的部分，不要重排全文。");

  const goal = lines.join("\n");
  return goal.length > ADJUDICATION_GOAL_MAX
    ? `${goal.slice(0, ADJUDICATION_GOAL_MAX - 1)}…`
    : goal;
}

/** custom 任务的 scope.docIds：来源文档 + 所属主题页，去重并限制上限。 */
export function scopeDocIdsForAdjudication(doc: AdjudicationDoc): string[] {
  const ids: string[] = [doc.docId];
  for (const topic of doc.topics) {
    if (!ids.includes(topic.id)) ids.push(topic.id);
  }
  return ids.slice(0, 20);
}
