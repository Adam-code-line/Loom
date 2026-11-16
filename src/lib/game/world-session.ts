import type { Scene3dBlockT, Scene3dDoorT } from "@/lib/chat/blocks-schema";

/**
 * 世界会话层（docs/世界块能力方案.md §三）——批 1 的唯一新基建。
 *
 * scene3d 的房间块是各自独立挂载的 React 组件，"同一个游戏"意味着玩家状态
 * （背包 / 所在房间 / 各房间得分）必须活到块外面。这里用项目既有的
 * "模块级缓存 + 订阅" 模式（artifacts/store、tool-gate 同款），不引状态库。
 *
 * 纪律（方案 §三）：
 *   - 玩家状态与房间定义分离：房间几何随便重生成，进度按 worldId 存活；
 *   - 写路径收敛：只有"引擎结果"（换房 / 拿道具 / 房间终局）写会话，渲染层
 *     不直接改字段；
 *   - 环境隔离：会话键带 surface 前缀，对话页与文档页互不串；分享页
 *     （canTravel=false）根本不进这个模块；
 *   - 持久化 localStorage + LRU 20 个世界，淘汰最旧而非全清（block-cache 教训）；
 *   - 房间注册表只存最小定义（doors / 中心点 / 出生点），房间几何本体在
 *     消息的块里——块卸载（长对话折叠早期消息）时注册随之失效，门退回虚掩。
 */

/** 会话所属环境：对话页 / 文档页。分享页（shared）不建立会话。 */
export type WorldSurface = "chat" | "document";

/** 房间最小定义：门触发与落点计算只需要这三样（由 SceneCanvas 挂载时注册）。 */
export interface WorldRoomDef {
  roomId: string;
  doors: Scene3dDoorT[];
  /** 房间内容中心（XZ）：entrySpawn 从门朝中心方向偏移落点。 */
  center: [number, number];
  /** 玩家出生点（块里 player.position 或原点）：没有回程门时的落点。 */
  spawn: [number, number];
  /**
   * 挂载者标识（每个块一个，组件里 useRef 生成）：注册幂等的依据。
   *
   * 没有它，React 的 StrictMode 双调用会出真故障——注册发生在渲染期，
   * 第一次渲染注册成功、第二次渲染看到"同名已存在"就判定冲突，于是块
   * 永远显示成"与另一处同名，此处仅作展示"，永远进不去。线上复现过：
   * 两个本该互通的房间都变成了卡片。
   */
  owner?: string;
}

/** 世界级玩家状态：跨块、跨刷新存活的只有这些（不存房间几何）。 */
export interface WorldState {
  worldId: string;
  /** 玩家当前所在房间（room id）；null = 尚未确定（第一个房间挂载时写入）。 */
  position: string | null;
  /** 背包：道具名 → 数量（requires 条件门查这张表；collectible 奖励写入）。 */
  bag: Record<string, number>;
  /** 各房间得分（房间内胜负沿用 rules 状态机，这里只存结果）。 */
  scoreByRoom: Record<string, number>;
  updatedAt: number;
}

/** LRU 上限：第 21 个世界淘汰最旧的（方案 §3.3）。 */
const WORLD_LIMIT = 20;
const KEY_PREFIX = "loom.world.v1";

// === 内存态 ===============================================================

const states = new Map<string, WorldState>();
const rooms = new Map<string, Map<string, WorldRoomDef>>();
const listeners = new Map<string, Set<(state: WorldState) => void>>();

/**
 * 注册表版本号：每次注册 / 接管 / 卸载都 +1。
 *
 * 为什么单独要一个：`getWorld` 的快照是世界状态对象，**注册表变化不会换它的
 * 引用**，useSyncExternalStore 因此不会重渲染。而卡片上的门状态（"可通行" /
 * "还没生成"）是在渲染期算的——注册表变了但卡片不重渲染，门就永远停在首帧
 * 的判定上。线上表现：AI 明明生成了厨房，客厅卡片里那扇门却一直写"还没生成"，
 * 点也点不动。订阅这个数字，注册表一变卡片就重算。
 */
const registryVersions = new Map<string, number>();

const sessionKey = (surface: WorldSurface, worldId: string) => `${surface}:${worldId}`;

function bumpRegistry(surface: WorldSurface, worldId: string) {
  const key = sessionKey(surface, worldId);
  registryVersions.set(key, (registryVersions.get(key) ?? 0) + 1);
}

/** 订阅用的版本号：变化即"注册表变了，门的状态要重算"。 */
export function getRegistryVersion(surface: WorldSurface, worldId: string): number {
  return registryVersions.get(sessionKey(surface, worldId)) ?? 0;
}

function notify(surface: WorldSurface, worldId: string) {
  const key = sessionKey(surface, worldId);
  const state = states.get(key);
  if (!state) return;
  const set = listeners.get(key);
  if (!set) return;
  for (const fn of set) fn(state);
}

// === 持久化（localStorage；SSR / Vitest 下静默 no-op）====================

/** 可注入的 Storage 桩：测试用它验证读写与淘汰（node 里没有 localStorage）。 */
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function storage(): StorageLike | null {
  if (typeof localStorage === "undefined") return null;
  try {
    return localStorage;
  } catch {
    return null; // 隐私模式等场景 getItem 都可能抛
  }
}

function stateStorageKey(surface: WorldSurface, worldId: string) {
  return `${KEY_PREFIX}.${surface}.${worldId}`;
}

function indexStorageKey(surface: WorldSurface) {
  return `${KEY_PREFIX}.index.${surface}`;
}

function readIndex(surface: WorldSurface): string[] {
  const raw = storage()?.getItem(indexStorageKey(surface));
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writeIndex(surface: WorldSurface, ids: string[]) {
  storage()?.setItem(indexStorageKey(surface), JSON.stringify(ids));
}

function persist(surface: WorldSurface, state: WorldState) {
  const store = storage();
  if (!store) return;
  store.setItem(stateStorageKey(surface, state.worldId), JSON.stringify(state));
  // LRU：updatedAt 排序，超限删最旧（连同它的存储与内存态一起清）
  const index = readIndex(surface).filter((id) => id !== state.worldId);
  index.push(state.worldId);
  const entries = index
    .map((id) => {
      const s = states.get(sessionKey(surface, id));
      return { id, updatedAt: s?.updatedAt ?? 0 };
    })
    .sort((a, b) => a.updatedAt - b.updatedAt);
  const overflow = entries.slice(0, Math.max(0, entries.length - WORLD_LIMIT));
  for (const { id } of overflow) {
    store.removeItem(stateStorageKey(surface, id));
    states.delete(sessionKey(surface, id));
    rooms.delete(sessionKey(surface, id));
    listeners.delete(sessionKey(surface, id));
    registryVersions.delete(sessionKey(surface, id));
  }
  writeIndex(
    surface,
    entries.slice(Math.max(0, entries.length - WORLD_LIMIT)).map((e) => e.id),
  );
}

function restore(surface: WorldSurface, worldId: string): WorldState | undefined {
  const raw = storage()?.getItem(stateStorageKey(surface, worldId));
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Partial<WorldState>;
    if (typeof parsed.worldId !== "string") return undefined;
    return {
      worldId: parsed.worldId,
      position: typeof parsed.position === "string" ? parsed.position : null,
      bag: typeof parsed.bag === "object" && parsed.bag !== null ? { ...parsed.bag } : {},
      scoreByRoom:
        typeof parsed.scoreByRoom === "object" && parsed.scoreByRoom !== null
          ? { ...parsed.scoreByRoom }
          : {},
      updatedAt: typeof parsed.updatedAt === "number" ? parsed.updatedAt : Date.now(),
    };
  } catch {
    return undefined;
  }
}

// === 房间注册表 ===========================================================

/**
 * 房间块挂载时注册自己的最小定义。
 *
 * 两种情况：
 *   - 同名且**同 owner**：同一个块的重渲染 / 流式更新 → 覆盖定义（门的落点
 *     可能变），广播一次；
 *   - 同名不同 owner（或老调用没带 owner）：**后注册者接管**，旧块由
 *     `isCurrentRoomOwner` 判定为"已被取代"。
 *
 * 第一版是"同名就返回 false（先到者胜）"，被两件事打了脸：StrictMode 的
 * 双调用把每个块都判成冲突；以及"让 AI 重做这个房间"时，新写的那份反而
 * 失效——用户看到的是"AI 说好了，但什么都没变"。
 */
export function registerRoom(
  surface: WorldSurface,
  worldId: string,
  def: WorldRoomDef,
): boolean {
  const key = sessionKey(surface, worldId);
  let table = rooms.get(key);
  if (!table) {
    table = new Map();
    rooms.set(key, table);
  }
  const existing = table.get(def.roomId);
  if (existing) {
    // 只有一个认得出的块（有 owner）才能接管另一份：没有 owner 的调用分不清
    // 是"重渲染"还是"另一个块"，保守起来按先到者胜（老行为，也是回归基线）
    if (def.owner === undefined || existing.owner === undefined) return false;
    if (existing.owner === def.owner) {
      // 同 owner：同一个块的重渲染/流式更新（门位可能变），更新并广播
      table.set(def.roomId, def);
      bumpRegistry(surface, worldId);
      notify(surface, worldId);
      return true;
    }
  }
  // 同名不同 owner：**后注册者接管**（不再判"冲突"）。
  //
  // 线上场景：用户觉得厨房没生成，点"让 AI 生成"——AI 又写了一个 kitchen
  // 块。旧块还在消息里，于是同一房间有两份定义。"先到者胜"会让**新写的
  // 那份失效**，用户看到的是"AI 说做好了，但什么都没变"，还会多出一张
  // 互相打架的卡片。改成后者接管：新块（在消息流更下方、后挂载）胜，
  // 旧块通过 isCurrentRoomOwner 得知自己已被取代，显示成历史提示。
  table.set(def.roomId, def);
  bumpRegistry(surface, worldId);
  notify(surface, worldId);
  return true;
}

/** 这个 owner 是否是当前生效的那份定义（被同名新块取代则返回 false）。 */
export function isCurrentRoomOwner(
  surface: WorldSurface,
  worldId: string,
  roomId: string,
  owner: string | undefined,
): boolean {
  if (owner === undefined) return true;
  const def = rooms.get(sessionKey(surface, worldId))?.get(roomId);
  // 还没注册（首帧，注册在 effect 里）→ 乐观认自己是当前，避免闪一下"被取代"
  if (!def) return true;
  return def.owner === owner;
}

export function unregisterRoom(
  surface: WorldSurface,
  worldId: string,
  roomId: string,
  owner?: string,
) {
  const table = rooms.get(sessionKey(surface, worldId));
  const existing = table?.get(roomId);
  if (!existing) return;
  // 冲突块（不同 owner、没注册成功）卸载时不能删掉真正注册者的条目：
  // 第一版没判 owner，两个同名块先后卸载会把对方的注册带走，门随机退回虚掩。
  if (owner !== undefined && existing.owner !== undefined && existing.owner !== owner) return;
  if (table!.delete(roomId)) {
    // 块卸载（滚出视野 / 长对话折叠）：实体门退回虚掩，同样要广播
    bumpRegistry(surface, worldId);
    notify(surface, worldId);
  }
}

export function getRoom(
  surface: WorldSurface,
  worldId: string,
  roomId: string,
): WorldRoomDef | undefined {
  return rooms.get(sessionKey(surface, worldId))?.get(roomId);
}

/** 目标房间是否已在场（已挂载的块）：门渲染成"实体门"还是"虚掩门"的依据。 */
export function hasRoom(surface: WorldSurface, worldId: string, roomId: string): boolean {
  return rooms.get(sessionKey(surface, worldId))?.has(roomId) ?? false;
}

/** 从房间块 payload 提取最小定义（SceneCanvas 调用；纯函数便于回归）。 */
export function buildRoomDef(block: Scene3dBlockT): WorldRoomDef {
  const playerPos = block.player?.position ?? [0, 0, 0];
  return {
    roomId: block.room!.id,
    doors: block.doors ?? [],
    center: roomCenterOf(block),
    spawn: [playerPos[0]!, playerPos[2]!],
  };
}

/** 房间内容中心：有地图用地图包围盒中心，否则用 objects 包围盒中心。 */
function roomCenterOf(block: Scene3dBlockT): [number, number] {
  const xs: number[] = [];
  const zs: number[] = [];
  if (block.map) {
    // 地图以 XZ 原点为中心铺开（parseGameMap 的约定），中心就是原点
    return [0, 0];
  }
  for (const obj of block.objects) {
    const p = obj.position ?? [0, 0, 0];
    xs.push(p[0]!);
    zs.push(p[2]!);
  }
  if (xs.length === 0) return [0, 0];
  const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
  return [avg(xs), avg(zs)];
}

// === 会话状态 =============================================================

export function getWorld(surface: WorldSurface, worldId: string): WorldState | null {
  return states.get(sessionKey(surface, worldId)) ?? null;
}

/**
 * 取（或恢复 / 创建）一个世界会话。第一个挂载的房间块调用：
 * localStorage 里有存档就恢复；没有就创建，并把 position 定到调用方的房间
 * （多个房间块同时首挂载时，先到者定 position——后到者的 ensure 不覆盖）。
 */
export function ensureWorld(
  surface: WorldSurface,
  worldId: string,
  fallbackRoomId: string,
): WorldState {
  const key = sessionKey(surface, worldId);
  let state = states.get(key);
  if (!state) {
    state = restore(surface, worldId);
  }
  if (!state) {
    state = { worldId, position: null, bag: {}, scoreByRoom: {}, updatedAt: Date.now() };
  }
  const isNew = !states.has(key);
  states.set(key, state);
  if (state.position === null) {
    state.position = fallbackRoomId;
    state.updatedAt = Date.now();
    persist(surface, state);
  } else if (isNew) {
    persist(surface, state);
  }
  notify(surface, worldId);
  return state;
}

/** 换房间：position 更新 + 落盘 + 通知。目标房间不存在时调用方负责提示。 */
export function travel(surface: WorldSurface, worldId: string, toRoomId: string) {
  const key = sessionKey(surface, worldId);
  const state = states.get(key);
  if (!state) return;
  if (state.position === toRoomId) return;
  // **不可变更新**，不能原地改 state.position。useSyncExternalStore 靠
  // getSnapshot 的引用变化判断要不要重渲染：原地改的话通知发了、React 拿
  // 到的还是同一个对象 → 所有房间块都不重渲染，position 换了房间画面却
  // 纹丝不动——线上"点击穿过去没有效果"就是它。
  const next: WorldState = { ...state, position: toRoomId, updatedAt: Date.now() };
  states.set(key, next);
  persist(surface, next);
  notify(surface, worldId);
}

/** 背包增减（门消耗钥匙 / 房间胜利奖励）。数量扣到 0 就删键，别留 0 值垃圾。 */
export function addBag(surface: WorldSurface, worldId: string, item: string, delta: number) {
  const key = sessionKey(surface, worldId);
  const state = states.get(key);
  if (!state) return;
  const count = (state.bag[item] ?? 0) + delta;
  // 与 travel 同理：不可变更新（原地改 bag 不会触发订阅者重渲染）
  const bag = { ...state.bag };
  if (count > 0) bag[item] = count;
  else delete bag[item];
  const next: WorldState = { ...state, bag, updatedAt: Date.now() };
  states.set(key, next);
  persist(surface, next);
  notify(surface, worldId);
}

export function bagCount(surface: WorldSurface, worldId: string, item: string): number {
  return states.get(sessionKey(surface, worldId))?.bag[item] ?? 0;
}

/** 房间终局时记分（won 才记；lost 不覆盖已有分——进度的乐观原则）。 */
export function setRoomScore(
  surface: WorldSurface,
  worldId: string,
  roomId: string,
  score: number,
) {
  const key = sessionKey(surface, worldId);
  const state = states.get(key);
  if (!state) return;
  if ((state.scoreByRoom[roomId] ?? -1) >= score) return;
  // 与 travel 同理：不可变更新
  const next: WorldState = {
    ...state,
    scoreByRoom: { ...state.scoreByRoom, [roomId]: score },
    updatedAt: Date.now(),
  };
  states.set(key, next);
  persist(surface, next);
  notify(surface, worldId);
}

// === 订阅 ===============================================================

/**
 * 世界状态订阅：房间块据此知道自己是不是"当前位置"（换房时全部房间块
 * 重渲染——原块变卡片、目标块亮起视口）。返回退订函数。
 */
export function subscribeWorld(
  surface: WorldSurface,
  worldId: string,
  fn: (state: WorldState) => void,
): () => void {
  const key = sessionKey(surface, worldId);
  let set = listeners.get(key);
  if (!set) {
    set = new Set();
    listeners.set(key, set);
  }
  set.add(fn);
  return () => {
    set!.delete(fn);
    if (set!.size === 0) listeners.delete(key);
  };
}

// === 跨块出生点传递（非持久）==============================================
/**
 * 从 A 房的门传送进 B 房时，出生点（spawnAt 或回程门旁）由 A 块算好放进
 * 这里，B 块挂载视口时**读后即清**取走——只活一次的渲染期数据，不进
 * WorldState（不落盘、不订阅）。
 */
const pendingEntries = new Map<string, [number, number]>();

const entryKey = (surface: WorldSurface, worldId: string, roomId: string) =>
  `${surface}:${worldId}::${roomId}`;

export function setPendingEntry(
  surface: WorldSurface,
  worldId: string,
  roomId: string,
  pos: [number, number],
) {
  pendingEntries.set(entryKey(surface, worldId, roomId), pos);
}

export function takePendingEntry(
  surface: WorldSurface,
  worldId: string,
  roomId: string,
): [number, number] | undefined {
  const key = entryKey(surface, worldId, roomId);
  const value = pendingEntries.get(key);
  pendingEntries.delete(key);
  return value;
}

/** 仅回归用：清空内存态（localStorage 由测试自行控制，模拟"刷新后恢复"）。 */
export function _resetForTests() {
  states.clear();
  rooms.clear();
  listeners.clear();
  pendingEntries.clear();
  registryVersions.clear();
}
