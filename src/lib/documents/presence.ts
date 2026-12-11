/**
 * 进程内在线表（C3，docs/03-文档系统与协作/实时协作优化方案.md）。
 *
 * 只解决"同一篇文档此刻还有谁在看/在写"，**不做权限来源**——能不能看
 * 文档仍然由 `docVisibleWhere` 在路由层判定；这里的数据全部是易失的，
 * 进程重启/多实例部署时会自然丢失或只看到本实例的人。
 *
 * 取舍：上 Redis / 协作服务是 C6 的预算，当前单人为主的文档量不值得。
 * 接口保持"join/leave/touch/setEditing/snapshot"的窄面，将来换成共享
 * 存储时只替换实现，路由与 UI 不动。
 *
 * 数据结构两张表：
 *   entries  : connectionId → { userId, name, lastSeen }  （一标签一行）
 *   editing  : userId → 最后声明"正在编辑"的时间戳（15s 过期）
 * 分开放是因为两者生命周期不同：关标签 = 立刻离开；停止输入 = 编辑态
 * 15s 后自然消失，不需要客户端每 5s 心跳一次布尔值。
 */

export interface PresenceMember {
  userId: string;
  name: string;
  editing: boolean;
}

interface PresenceEntry {
  connectionId: string;
  userId: string;
  name: string;
  lastSeen: number;
}

interface PresenceRoom {
  entries: Map<string, PresenceEntry>;
  editing: Map<string, number>;
  listeners: Set<() => void>;
}

/** SSE 心跳 10s；超过 30s 没有任何心跳 = 掉线（C3 验收口径）。 */
const STALE_MS = 30_000;
/** "正在编辑"声明的有效期：到期自动落回在线。 */
const EDITING_TTL_MS = 15_000;

const rooms = new Map<string, PresenceRoom>();

function room(docId: string): PresenceRoom {
  let existing = rooms.get(docId);
  if (!existing) {
    existing = { entries: new Map(), editing: new Map(), listeners: new Set() };
    rooms.set(docId, existing);
  }
  return existing;
}

function notify(docId: string): void {
  const current = rooms.get(docId);
  if (!current) return;
  for (const listener of current.listeners) {
    try {
      listener();
    } catch {
      // 单个连接发送失败不影响其他人；它会在自己的心跳里被清理。
    }
  }
}

export function joinPresence(
  docId: string,
  entry: { connectionId: string; userId: string; name: string },
): void {
  room(docId).entries.set(entry.connectionId, { ...entry, lastSeen: Date.now() });
  notify(docId);
}

export function leavePresence(docId: string, connectionId: string): void {
  const current = rooms.get(docId);
  if (!current) return;
  current.entries.delete(connectionId);
  if (current.entries.size === 0 && current.listeners.size === 0) {
    rooms.delete(docId);
  }
  notify(docId);
}

/** SSE 心跳：只刷新活跃时间，不触发广播（快照内容没变）。 */
export function touchPresence(docId: string, connectionId: string): void {
  const entry = rooms.get(docId)?.entries.get(connectionId);
  if (entry) entry.lastSeen = Date.now();
}

/** 声明/撤销"正在编辑"（由保存前的输入活动调用）。 */
export function setPresenceEditing(docId: string, userId: string, editing: boolean): void {
  const current = room(docId);
  if (editing) current.editing.set(userId, Date.now());
  else current.editing.delete(userId);
  notify(docId);
  // 没有任何连接、也没有编辑声明时顺手回收空房，避免长尾文档在内存里
  // 留一张空表（POST 可能先于 SSE 连接到达，也可能在服务重启后残留）。
  if (
    current.entries.size === 0 &&
    current.listeners.size === 0 &&
    current.editing.size === 0
  ) {
    rooms.delete(docId);
  }
}

/** 当前在线快照：按 userId 去重（多标签），编辑中优先排序。 */
export function presenceSnapshot(docId: string): PresenceMember[] {
  const current = rooms.get(docId);
  if (!current) return [];
  const now = Date.now();

  for (const [connectionId, entry] of current.entries) {
    if (now - entry.lastSeen > STALE_MS) current.entries.delete(connectionId);
  }
  for (const [userId, at] of current.editing) {
    if (now - at > EDITING_TTL_MS) current.editing.delete(userId);
  }

  const byUser = new Map<string, PresenceMember>();
  for (const entry of current.entries.values()) {
    const existing = byUser.get(entry.userId);
    if (!existing) {
      byUser.set(entry.userId, { userId: entry.userId, name: entry.name, editing: false });
    }
  }
  for (const member of byUser.values()) {
    member.editing = current.editing.has(member.userId);
  }
  return [...byUser.values()].sort(
    (a, b) => Number(b.editing) - Number(a.editing) || a.name.localeCompare(b.name),
  );
}

/** SSE 连接订阅"快照可能已变化"；返回取消订阅。 */
export function subscribePresence(docId: string, listener: () => void): () => void {
  const current = room(docId);
  current.listeners.add(listener);
  return () => {
    const latest = rooms.get(docId);
    latest?.listeners.delete(listener);
    if (latest && latest.entries.size === 0 && latest.listeners.size === 0) {
      rooms.delete(docId);
    }
  };
}
