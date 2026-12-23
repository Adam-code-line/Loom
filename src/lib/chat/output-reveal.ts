/**
 * 对话产出右栏联动的纯逻辑（客户端安全，不碰 prisma）：
 *   - 新产出差集：与已见集合比对，产出刚出现、尚未提示的文档；
 *   - 已提示去重：按会话存 sessionStorage，刷新 / 切走再回来不重弹；
 *   - 自动打开偏好：localStorage 本地开关，默认开启。
 *
 * 存储访问全部带 try/catch 与空环境降级（隐私模式 / SSR 下不影响主流程）。
 */

export type OutputRevealSource = "task_deliverable" | "outputs_diff";

export interface OutputRevealInput {
  docId: string;
  source: OutputRevealSource;
  /** 已知标题时随触发带上（避免窄屏提示条再取一次文档）。 */
  title?: string | null;
}

export const OUTPUT_AUTO_OPEN_STORAGE_KEY = "loom:chat-output-auto-open";
export const OUTPUT_SEEN_STORAGE_PREFIX = "loom:chat-outputs-seen:";
/** 每个会话记住的已提示 docId 上限：超过只保留最近一批。 */
export const OUTPUT_SEEN_LIMIT = 50;

function resolveStorage(
  kind: "local" | "session",
  storage?: Storage | null,
): Storage | null {
  if (storage !== undefined) return storage;
  try {
    if (typeof window === "undefined") return null;
    return kind === "session" ? window.sessionStorage : window.localStorage;
  } catch {
    return null;
  }
}

/** 差集：docs 里尚未出现在 known 中的条目（保持 docs 顺序；去重同批重复 id）。 */
export function newOutputRefs<T extends { id: string }>(
  known: ReadonlySet<string>,
  docs: readonly T[],
): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const doc of docs) {
    if (!doc.id || known.has(doc.id) || seen.has(doc.id)) continue;
    seen.add(doc.id);
    out.push(doc);
  }
  return out;
}

export function seenOutputStorageKey(conversationId: string): string {
  return `${OUTPUT_SEEN_STORAGE_PREFIX}${conversationId}`;
}

/** 解析已提示列表：坏 JSON / 非数组 / 超长 id 一律过滤，只留合法字符串。 */
export function parseSeenOutputIds(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is string => typeof item === "string" && item.length > 0 && item.length <= 64)
      .slice(-OUTPUT_SEEN_LIMIT);
  } catch {
    return [];
  }
}

export function loadSeenOutputIds(
  conversationId: string,
  storage?: Storage | null,
): Set<string> {
  if (!conversationId) return new Set();
  const store = resolveStorage("session", storage);
  if (!store) return new Set();
  try {
    return new Set(parseSeenOutputIds(store.getItem(seenOutputStorageKey(conversationId))));
  } catch {
    return new Set();
  }
}

/** 把 docId 记入本会话已提示列表（去重、封顶）。 */
export function markOutputIdsSeen(
  conversationId: string,
  ids: readonly string[],
  storage?: Storage | null,
): void {
  if (!conversationId || ids.length === 0) return;
  const store = resolveStorage("session", storage);
  if (!store) return;
  try {
    const key = seenOutputStorageKey(conversationId);
    const current = parseSeenOutputIds(store.getItem(key));
    const merged = [...current];
    for (const id of ids) {
      if (id && !merged.includes(id)) merged.push(id);
    }
    store.setItem(key, JSON.stringify(merged.slice(-OUTPUT_SEEN_LIMIT)));
  } catch {
    // 存储不可用只影响去重记忆，不阻断展示。
  }
}

export function parseOutputAutoOpen(raw: string | null | undefined): boolean {
  return raw !== "0";
}

export function loadOutputAutoOpenPref(storage?: Storage | null): boolean {
  const store = resolveStorage("local", storage);
  if (!store) return true;
  try {
    return parseOutputAutoOpen(store.getItem(OUTPUT_AUTO_OPEN_STORAGE_KEY));
  } catch {
    return true;
  }
}

export function saveOutputAutoOpenPref(
  enabled: boolean,
  storage?: Storage | null,
): void {
  const store = resolveStorage("local", storage);
  if (!store) return;
  try {
    store.setItem(OUTPUT_AUTO_OPEN_STORAGE_KEY, enabled ? "1" : "0");
  } catch {
    // 偏好写失败只影响下次进入的默认值。
  }
}
