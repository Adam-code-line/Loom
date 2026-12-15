/**
 * F2 待裁决队列（docs/00-总览与理念/第二大脑能力补全方案.md F2）。
 *
 * 纯函数层：解析「## 待确认」与正文行内标记、稳定去重 key、裁决校验、
 * 按裁决生成 custom 任务目标。检测复用 `lint.ts` 的 `findConflictSuspects`
 * 与 `conflict.ts` 的标记格式，不建第二套矛盾检测器。
 *
 * 这里不 import Prisma / node:crypto，客户端与测试可直接使用。
 */

export const ADJUDICATION_KINDS = ["conflict", "pending", "marker"] as const;
export type AdjudicationKind = (typeof ADJUDICATION_KINDS)[number];

export const ADJUDICATION_KIND_LABELS: Record<AdjudicationKind, string> = {
  conflict: "疑似矛盾",
  pending: "待确认条目",
  marker: "正文待确认标记",
};

export const ADJUDICATION_DECISIONS = [
  "adopt_a",
  "adopt_b",
  "keep_both",
  "neither",
  "resolved",
] as const;
export type AdjudicationDecision = (typeof ADJUDICATION_DECISIONS)[number];

export const ADJUDICATION_DECISION_LABELS: Record<AdjudicationDecision, string> = {
  adopt_a: "采纳 A 说法",
  adopt_b: "采纳 B 说法",
  keep_both: "保留双方，注明适用条件",
  neither: "写一句正确说法",
  resolved: "已核实，保留现状",
};

export const ADJUDICATION_NOTE_MAX = 500;
export const ADJUDICATION_EXCERPT_MAX = 280;
export const ADJUDICATION_GOAL_MAX = 2000;

/** 每篇文档最多解析的条目数（防超长页面拖垮扫描）。 */
export const MAX_ITEMS_PER_DOC = 30;
const KEY_TEXT_CAP = 1000;

export interface AdjudicationClaim {
  docId: string;
  docTitle: string;
  excerpt: string;
}

export interface AdjudicationTopicRef {
  id: string;
  title: string;
}

export interface AdjudicationItem {
  key: string;
  kind: AdjudicationKind;
  detail: string;
  claims: AdjudicationClaim[];
  topics: AdjudicationTopicRef[];
}

export interface LoadedAdjudicationItem extends AdjudicationItem {
  editableDocIds: string[];
  draftable: boolean;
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

export function isAdjudicationKind(value: unknown): value is AdjudicationKind {
  return (
    typeof value === "string" &&
    (ADJUDICATION_KINDS as readonly string[]).includes(value)
  );
}

export function isAdjudicationDecision(value: unknown): value is AdjudicationDecision {
  return (
    typeof value === "string" &&
    (ADJUDICATION_DECISIONS as readonly string[]).includes(value)
  );
}

/** 两种说法可以二选一；单项「待确认」只保留现状或更正。 */
export function decisionsForKind(kind: AdjudicationKind): readonly AdjudicationDecision[] {
  return kind === "conflict"
    ? ["adopt_a", "adopt_b", "keep_both", "neither"]
    : ["resolved", "neither"];
}

export function decisionLabel(kind: AdjudicationKind, decision: AdjudicationDecision): string {
  if (decision === "neither") {
    return kind === "conflict" ? "都不对，写一句正确说法" : "需更正，写一句正确说法";
  }
  return ADJUDICATION_DECISION_LABELS[decision];
}

export function decisionHint(
  kind: AdjudicationKind,
  decision: AdjudicationDecision,
): string {
  switch (decision) {
    case "adopt_a":
      return "以 A 为准，另一侧据此修订";
    case "adopt_b":
      return "以 B 为准，另一侧据此修订";
    case "keep_both":
      return "两种说法都保留，必须写清各自适用条件";
    case "neither":
      return kind === "conflict"
        ? "两种说法都不准确，写一句正确结论"
        : "这条待确认不准确，写一句正确说法";
    case "resolved":
      return "已经核实无误，保留现状，不再追问";
    default: {
      const exhaustive: never = decision;
      return exhaustive;
    }
  }
}

export function decisionNeedsNote(
  _kind: AdjudicationKind,
  decision: AdjudicationDecision,
): boolean {
  return decision === "keep_both" || decision === "neither";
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

export function conflictAdjudicationKey(
  aDocId: string,
  aExcerpt: string,
  bDocId: string,
  bExcerpt: string,
): string {
  const left = `${aDocId}\u0000${normalizeText(aExcerpt)}`;
  const right = `${bDocId}\u0000${normalizeText(bExcerpt)}`;
  const ordered = left <= right ? [left, right] : [right, left];
  return `conflict:${stableHash(ordered.join("\u0001"))}`;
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
  kind: AdjudicationKind,
  decision: unknown,
  note: unknown,
): AdjudicationValidation {
  if (!isAdjudicationDecision(decision)) {
    return { ok: false, error: "裁决选项无效" };
  }
  if (!decisionsForKind(kind).includes(decision)) {
    return { ok: false, error: "这条待裁决不支持这个裁决选项" };
  }
  if (note !== undefined && note !== null && typeof note !== "string") {
    return { ok: false, error: "补充说明必须是文本" };
  }
  const trimmed = typeof note === "string" ? note.trim() : "";
  if (trimmed.length > ADJUDICATION_NOTE_MAX) {
    return { ok: false, error: `补充说明最多 ${ADJUDICATION_NOTE_MAX} 字` };
  }
  if (decisionNeedsNote(kind, decision) && !trimmed) {
    return {
      ok: false,
      error: decision === "keep_both" ? "保留双方时必须写明适用条件" : "请写一句正确说法",
    };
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
  item: AdjudicationItem,
  decision: AdjudicationDecision,
  note: string,
): string {
  const safeNote = short(note, ADJUDICATION_NOTE_MAX);
  const claims = item.claims;
  const a = claims[0];
  const b = claims[1];
  const lines: string[] = [
    "用户在「待裁决」清单中给出一条裁决，请按这个裁决起草文档修改提案。",
    "硬性要求：只能调用 propose_edit 产出待签收提案，绝对不能直接修改文档（签收前任何正文都不得变化）。修改前先用 read_doc mode=full 读完整正文，newContent 必须是修改后的完整正文；至少提出一条能落实裁决的提案，并在 finish_task 中列出 proposalIds。",
  ];

  if (item.kind === "conflict" && a && b) {
    lines.push(
      `裁决类型：疑似矛盾。${docRef(a.docId, a.docTitle)} 的说法 A：${short(a.excerpt, 140)}；${docRef(b.docId, b.docTitle)} 的说法 B：${short(b.excerpt, 140)}。`,
    );
    switch (decision) {
      case "adopt_a":
        lines.push(
          `用户裁决：${decisionLabel(item.kind, decision)}——以说法 A 为准。请修订 ${docRef(b.docId, b.docTitle)} 中与之矛盾的表述，使其与 A 一致或明确标注不采用；不要删掉 A 的正确结论。`,
        );
        break;
      case "adopt_b":
        lines.push(
          `用户裁决：${decisionLabel(item.kind, decision)}——以说法 B 为准。请修订 ${docRef(a.docId, a.docTitle)} 中与之矛盾的表述，使其与 B 一致或明确标注不采用；不要删掉 B 的正确结论。`,
        );
        break;
      case "keep_both":
        lines.push(
          `用户裁决：${decisionLabel(item.kind, decision)}。适用条件：${safeNote}。请修订相关文档，保留两种说法但明确写出各自适用条件，并移除已解决的「待确认」标记。`,
        );
        break;
      case "neither":
        lines.push(
          `用户裁决：${decisionLabel(item.kind, decision)}。正确说法：${safeNote}。请据此修订相关文档，使正文与正确说法一致，并移除已解决的「待确认」标记。`,
        );
        break;
      case "resolved":
        lines.push("用户裁决：已核实，保留现状。无需修改正文。");
        break;
      default: {
        const exhaustive: never = decision;
        void exhaustive;
      }
    }
  } else if (a) {
    const label = item.kind === "marker" ? "正文待确认标记" : "主题页/文档「## 待确认」条目";
    lines.push(
      `裁决类型：${label}。来源 ${docRef(a.docId, a.docTitle)}，原文：${short(a.excerpt, 160)}${item.detail ? `（说明：${short(item.detail, 120)}）` : ""}。`,
    );
    switch (decision) {
      case "resolved":
        lines.push("用户裁决：已核实，保留现状。无需修改正文。");
        break;
      case "neither":
        lines.push(
          `用户裁决：${decisionLabel(item.kind, decision)}。正确说法：${safeNote}。请修订 ${docRef(a.docId, a.docTitle)} 的对应段落，使其与正确说法一致，并移除已解决的「待确认」标记。`,
        );
        break;
      default:
        lines.push(
          `用户裁决：${decisionLabel(item.kind, decision)}${safeNote ? `；说明：${safeNote}` : ""}。`,
        );
        break;
    }
  } else {
    lines.push("这条待裁决没有可引用的原文摘录，请以用户说明为准。");
  }

  if (item.topics.length > 0) {
    const refs = item.topics
      .slice(0, 5)
      .map((t) => docRef(t.id, t.title))
      .join("、");
    lines.push(
      `如果同一分歧也出现在所属主题页 ${refs} 的「## 待确认」或正文中，请一并按裁决修订（同样走 propose_edit）。`,
    );
  }
  lines.push("保留原有 [[双链]] 与代码/围栏块；只改与裁决相关的部分，不要重排全文。");

  const goal = lines.join("\n");
  return goal.length > ADJUDICATION_GOAL_MAX
    ? `${goal.slice(0, ADJUDICATION_GOAL_MAX - 1)}…`
    : goal;
}

/** custom 任务的 scope.docIds：两份说法来源 + 所属主题页，去重并限制上限。 */
export function scopeDocIdsForAdjudication(item: AdjudicationItem): string[] {
  const ids: string[] = [];
  for (const claim of item.claims) {
    if (!ids.includes(claim.docId)) ids.push(claim.docId);
  }
  for (const topic of item.topics) {
    if (!ids.includes(topic.id)) ids.push(topic.id);
  }
  return ids.slice(0, 20);
}
