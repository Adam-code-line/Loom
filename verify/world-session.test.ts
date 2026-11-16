/**
 * 世界会话层 + 世界协议 + 门判定纯函数 自检（世界块批 1）。
 *
 *   npx vitest run verify/world-session.test.ts
 *
 * 覆盖（docs/世界块能力方案.md §九 的批 1 部分）：
 *   1. 会话层：ensureWorld / travel / bag / score / 订阅 / 环境隔离
 *   2. 持久化：localStorage 恢复（模拟刷新）+ LRU 20 世界淘汰最旧
 *   3. 房间注册表：先到者胜 / 卸载退回 / pendingEntry 读后即清
 *   4. 协议：world/room/doors 的 superRefine 自洽规则（自愈循环靠它）
 *   5. 引擎：findDoorAt / nearestDoor / entrySpawn / buildRoomDef
 */
import { vi } from "vitest";

import {
  Scene3dPayloadSchema,
  type Scene3dBlockT,
  type Scene3dDoorT,
} from "../src/lib/chat/blocks-schema";
import {
  _resetForTests,
  addBag,
  bagCount,
  buildRoomDef,
  ensureWorld,
  getRoom,
  getWorld,
  hasRoom,
  isCurrentRoomOwner,
  registerRoom,
  setPendingEntry,
  setRoomScore,
  subscribeWorld,
  takePendingEntry,
  travel,
  unregisterRoom,
} from "../src/lib/game/world-session";
import {
  DOOR_HINT_RADIUS,
  DOOR_TRIGGER_RADIUS,
  ENTRY_OFFSET,
  entrySpawn,
  findDoorAt,
  nearestDoor,
} from "../src/components/render/scene3d/engine";

import { check } from "./_harness";

/* ---- localStorage 桩（node 下没有；world-session 每次 storage() 现读）---- */

const storeMap = new Map<string, string>();
const fakeStorage = {
  getItem: (k: string) => storeMap.get(k) ?? null,
  setItem: (k: string, v: string) => void storeMap.set(k, String(v)),
  removeItem: (k: string) => void storeMap.delete(k),
};
(globalThis as Record<string, unknown>).localStorage = fakeStorage;

/** 让每个世界拿到可区分的 updatedAt（LRU 排序的前提）。 */
function withTick<T>(fn: () => T): T {
  let tick = 1000;
  const spy = vi.spyOn(Date, "now").mockImplementation(() => (tick += 100));
  try {
    return fn();
  } finally {
    spy.mockRestore();
  }
}

const door = (over: Partial<Scene3dDoorT> & { to: Scene3dDoorT["to"] }): Scene3dDoorT => ({
  at: [0, 0],
  ...over,
});

/* ---- 1. 会话层 ---- */

_resetForTests();
withTick(() => {
  const a = ensureWorld("chat", "w1", "living");
  check("ensureWorld 创建会话并把 position 定到首房间", a.position === "living" && a.worldId === "w1");
  const b = ensureWorld("chat", "w1", "kitchen");
  check(
    "多房间块同时首挂载：先到者定 position，后到者不覆盖",
    b.position === "living" && b === a,
  );
});

// 订阅：travel / addBag / setRoomScore 都要通知
_resetForTests();
withTick(() => {
  ensureWorld("chat", "w2", "living");
  let hits = 0;
  let lastPos: string | null = null;
  const off = subscribeWorld("chat", "w2", (s) => {
    hits += 1;
    lastPos = s.position;
  });
  travel("chat", "w2", "kitchen");
  check("travel 更新 position 并通知订阅者", lastPos === "kitchen" && hits >= 1);
  travel("chat", "w2", "kitchen");
  check("travel 到同一房间不重复通知（引用幂等）", hits === 1);
  off();
  travel("chat", "w2", "hall");
  check("退订后不再收到通知", lastPos === "kitchen");
});

// 快照必须是**新对象**：useSyncExternalStore 靠 getSnapshot 的引用变化决定
// 要不要重渲染。原地改 state.position 的话，通知发了但引用没变 → React bail
// out → position 换了房间、画面纹丝不动。线上"点击穿过去没有效果"就是它。
_resetForTests();
withTick(() => {
  ensureWorld("chat", "w8", "living");
  const before = getWorld("chat", "w8");
  travel("chat", "w8", "kitchen");
  const after = getWorld("chat", "w8");
  check(
    "travel 后快照换新引用（否则 useSyncExternalStore 不重渲染）",
    after?.position === "kitchen" && before !== after,
  );
  const bagBefore = getWorld("chat", "w8");
  addBag("chat", "w8", "red-key", 1);
  check("addBag 后快照换新引用", getWorld("chat", "w8") !== bagBefore);
  const scoreBefore = getWorld("chat", "w8");
  setRoomScore("chat", "w8", "living", 5);
  check("setRoomScore 后快照换新引用", getWorld("chat", "w8") !== scoreBefore);
});

// 背包与记分
_resetForTests();
withTick(() => {
  ensureWorld("chat", "w3", "living");
  addBag("chat", "w3", "red-key", 1);
  addBag("chat", "w3", "red-key", 1);
  check("addBag 累计 + bagCount 读取", bagCount("chat", "w3", "red-key") === 2);
  addBag("chat", "w3", "red-key", -1);
  check("扣减后剩 1", bagCount("chat", "w3", "red-key") === 1);
  addBag("chat", "w3", "red-key", -1);
  check("扣到 0 删键（不留 0 值垃圾）", bagCount("chat", "w3", "red-key") === 0);
  addBag("chat", "w3", "coin", -5);
  check("扣成负数也删键", bagCount("chat", "w3", "coin") === 0);
  setRoomScore("chat", "w3", "living", 10);
  setRoomScore("chat", "w3", "living", 4);
  setRoomScore("chat", "w3", "living", 7);
  check("setRoomScore 只升不降（进度乐观原则）", getWorld("chat", "w3")?.scoreByRoom.living === 10);
});

// 环境隔离
_resetForTests();
withTick(() => {
  ensureWorld("chat", "w4", "living");
  travel("chat", "w4", "kitchen");
  ensureWorld("document", "w4", "living");
  check(
    "同一 worldId 在对话页与文档页是两个会话（surface 前缀隔离）",
    getWorld("chat", "w4")?.position === "kitchen" && getWorld("document", "w4")?.position === "living",
  );
});

/* ---- 2. 持久化 ---- */

_resetForTests();
withTick(() => {
  ensureWorld("chat", "w5", "living");
  travel("chat", "w5", "kitchen");
  addBag("chat", "w5", "red-key", 1);
  // 模拟刷新：清内存态，localStorage 保留
  _resetForTests();
  const restored = ensureWorld("chat", "w5", "living");
  check(
    "刷新后恢复：position 与背包从 localStorage 回来",
    restored.position === "kitchen" && bagCount("chat", "w5", "red-key") === 1,
  );
});

// LRU：第 21 个世界淘汰最旧的
_resetForTests();
storeMap.clear();
withTick(() => {
  for (let i = 1; i <= 21; i++) {
    ensureWorld("chat", `world-${String(i).padStart(2, "0")}`, "spawn");
  }
  const gone = getWorld("chat", "world-01");
  const kept = getWorld("chat", "world-21");
  check(
    "LRU 20：第 21 个世界把最旧的挤出（内存与存储都清）",
    gone === null && kept !== null,
  );
  const indexRaw = storeMap.get("loom.world.v1.index.chat");
  const index: unknown = indexRaw ? JSON.parse(indexRaw) : [];
  check(
    "LRU 索引与存储键一致（长度 20，不含被淘汰者）",
    Array.isArray(index) && index.length === 20 && !index.includes("world-01"),
  );
});

/* ---- 3. 房间注册表 ---- */

_resetForTests();
const roomDef = (roomId: string, doors: Scene3dDoorT[] = []) => ({
  roomId,
  doors,
  center: [0, 1] as [number, number],
  spawn: ([2, 3] as [number, number]),
});
withTick(() => {
  check(
    "registerRoom 先到者胜：同名房间第二个注册失败",
    registerRoom("chat", "w6", roomDef("living")) &&
      !registerRoom("chat", "w6", roomDef("living")),
  );
  registerRoom("chat", "w6", roomDef("kitchen"));
  check(
    "hasRoom / getRoom：目标在场判定的依据",
    hasRoom("chat", "w6", "kitchen") && !hasRoom("chat", "w6", "hall") && getRoom("chat", "w6", "kitchen")?.roomId === "kitchen",
  );
  unregisterRoom("chat", "w6", "kitchen");
  check("unregisterRoom 后门退回虚掩（hasRoom=false）", !hasRoom("chat", "w6", "kitchen"));

  // StrictMode 回归：同一个块（同 owner）在双渲染里注册两次必须都成功——
  // 第一版把第二次当冲突，结果所有房间块都显示成"与另一处同名"，永远进不去。
  registerRoom("chat", "w7", { ...roomDef("hall"), owner: "owner-a" });
  check(
    "同 owner 重复注册 → 幂等成功（StrictMode 不再误判冲突）",
    registerRoom("chat", "w7", { ...roomDef("hall"), owner: "owner-a" }),
  );
  // 同名不同 owner：后注册者接管（用户点"让 AI 生成"重做某房间时，新写的
  // 那份必须生效；第一版让它失败，用户看到的是"AI 说好了但什么都没变"）
  check("同名不同 owner → 后注册者接管", registerRoom("chat", "w7", { ...roomDef("hall"), owner: "owner-b" }));
  check(
    "接管后：新块是当前定义、旧块被判定取代",
    isCurrentRoomOwner("chat", "w7", "hall", "owner-b") &&
      !isCurrentRoomOwner("chat", "w7", "hall", "owner-a"),
  );
  unregisterRoom("chat", "w7", "hall", "owner-a");
  check(
    "旧块卸载不删接管者（卸载要校验 owner）",
    hasRoom("chat", "w7", "hall") &&
      getRoom("chat", "w7", "hall")?.owner === "owner-b" &&
      isCurrentRoomOwner("chat", "w7", "hall", "owner-b"),
  );
  unregisterRoom("chat", "w7", "hall", "owner-b");
  check("本人卸载才真删", !hasRoom("chat", "w7", "hall"));
  check("注册表空时 owner 查询乐观为 true（首帧不闪“被取代”）", isCurrentRoomOwner("chat", "w7", "hall", "x"));

  setPendingEntry("chat", "w6", "living", [5, 6]);
  const taken = takePendingEntry("chat", "w6", "living");
  check("pendingEntry 读后即清（传送出生点只活一次）", taken?.[0] === 5 && takePendingEntry("chat", "w6", "living") === undefined);
});

/* ---- 4. 协议（superRefine）---- */

const basePayload = {
  kind: "scene3d",
  controls: { move: "wasd" },
  objects: [{ geometry: "box", position: [0, 0, 0] }],
  world: { id: "my-house", title: "我的家" },
  room: { id: "living-room", title: "客厅" },
  doors: [{ at: [2, 0], to: { room: "kitchen" }, label: "通往厨房" }],
} as const;

{
  const ok = Scene3dPayloadSchema.safeParse(basePayload);
  check(
    "最小世界 payload 通过（world+room+doors+controls）",
    ok.success,
    ok.success ? "" : ok.error.issues.map((i) => i.message).join(";"),
  );
}

{
  const bad = Scene3dPayloadSchema.safeParse({ ...basePayload, room: undefined });
  check(
    "doors 无 room → issue（门的地址）",
    !bad.success && bad.error.issues.some((i) => i.message.includes("room")),
  );
  const badCtl = Scene3dPayloadSchema.safeParse({ ...basePayload, controls: undefined });
  check(
    "doors 无 controls → issue（门靠走动触发）",
    !badCtl.success && badCtl.error.issues.some((i) => i.message.includes("controls")),
  );
  const both = Scene3dPayloadSchema.safeParse({
    ...basePayload,
    doors: [{ at: [0, 0], to: { room: "kitchen", doc: "d1" } }],
  });
  check(
    "to.room 与 to.doc 同时给 → issue",
    !both.success && both.error.issues.some((i) => i.message.includes("恰好给一个")),
  );
  const none = Scene3dPayloadSchema.safeParse({
    ...basePayload,
    doors: [{ at: [0, 0], to: {} }],
  });
  check(
    "to.room 与 to.doc 都不给 → issue",
    !none.success && none.error.issues.some((i) => i.message.includes("恰好给一个")),
  );
  const self = Scene3dPayloadSchema.safeParse({
    ...basePayload,
    doors: [{ at: [0, 0], to: { room: "living-room" } }],
  });
  check(
    "门指向房间自己 → issue",
    !self.success && self.error.issues.some((i) => i.message.includes("指向房间自己")),
  );
  const soloWorld = Scene3dPayloadSchema.safeParse({ ...basePayload, room: undefined, doors: undefined });
  check(
    "world 无 room → issue",
    !soloWorld.success && soloWorld.error.issues.some((i) => i.message.includes("world")),
  );
  // 线上翻车（2026-11-16 第二次）：块带 room/doors 却漏 controls，渲染层在
  // deriveCameraRig(controls.camera) 处崩成 Next 错误覆盖层。schema 必须拦住。
  const roomNoCtl = Scene3dPayloadSchema.safeParse({
    kind: "scene3d",
    controls: undefined,
    objects: [{ geometry: "box" }],
    world: { id: "house" },
    room: { id: "living" },
    doors: [{ at: [0, 0], to: { room: "kitchen" } }],
  });
  check(
    "room 无 controls → issue（房间必须能走进去）",
    !roomNoCtl.success && roomNoCtl.error.issues.some((i) => i.message.includes("room 必须与 controls")),
  );
}

{
  const upper = Scene3dPayloadSchema.safeParse({ ...basePayload, world: { id: "My-House" } });
  check("世界 id 大写被拒（ROOM_ID_RE：小写/数字/连字符）", !upper.success);
  const over = Scene3dPayloadSchema.safeParse({
    ...basePayload,
    doors: Array.from({ length: 9 }, (_, i) => ({ at: [i, 0], to: { room: `r${i}` } })),
  });
  check("doors > 8 被拒", !over.success);
}

{
  const reward = Scene3dPayloadSchema.safeParse({
    ...basePayload,
    objects: [{ geometry: "box", collectible: 1, position: [0, 0, 0] }],
    rules: { mode: "move", win: { collectAll: true }, reward: { item: "red-key", count: 1 } },
  });
  check(
    "rules.reward 合法（条件门的钥匙来源）",
    reward.success,
    reward.success ? "" : reward.error.issues.map((i) => i.message).join(";"),
  );
  const badReward = Scene3dPayloadSchema.safeParse({
    ...basePayload,
    objects: [{ geometry: "box", collectible: 1, position: [0, 0, 0] }],
    rules: { mode: "move", win: { collectAll: true }, reward: { item: "Red Key" } },
  });
  check("reward.item 带空格/大写被拒（与 ROOM_ID_RE 同款字符集）", !badReward.success);
}

{
  // 旧 payload（无任何新增字段）零回归
  const plain = Scene3dPayloadSchema.safeParse({
    kind: "scene3d",
    controls: { move: "wasd" },
    objects: [{ geometry: "sphere" }],
  });
  check("无 world/room/doors 的旧 payload 照常通过", plain.success);
}

/* ---- 5. 引擎纯函数 ---- */

{
  const doors: Scene3dDoorT[] = [
    door({ at: [2, 0], to: { room: "kitchen" }, label: "北门" }),
    door({ at: [-2, 0], to: { room: "hall" } }),
  ];
  const hit = findDoorAt({ x: 2.4, z: 0.2 }, doors);
  check(
    "findDoorAt：圈内命中最近的门",
    hit?.to.room === "kitchen",
  );
  const miss = findDoorAt({ x: 2.4, z: 0.2 }, doors, 0.3);
  check(`findDoorAt：半径收紧后不命中（触发半径 ${DOOR_TRIGGER_RADIUS}）`, miss === null);
  const near = nearestDoor({ x: 0.9, z: 0 }, doors);
  check(
    `nearestDoor：提示半径 ${DOOR_HINT_RADIUS} 内返回最近门与距离`,
    near?.door.to.room === "kitchen" && typeof near.dist === "number",
  );
  const noNear = nearestDoor({ x: 50, z: 50 }, doors);
  check("nearestDoor：远处返回 null", noNear === null);
}

{
  const target = {
    roomId: "kitchen",
    doors: [door({ at: [0, -4], to: { room: "living" } })],
    center: [0, 0] as [number, number],
    spawn: [1, 1] as [number, number],
  };
  const spawn = entrySpawn(target, "living");
  check(
    `entrySpawn：有回程门 → 门位朝房间中心偏移 ${ENTRY_OFFSET}`,
    Math.hypot(spawn[0] - 0, spawn[1] - (-4 + ENTRY_OFFSET)) < 1e-9,
    JSON.stringify(spawn),
  );
  const noBack = entrySpawn({ ...target, doors: [] }, "living");
  check("entrySpawn：无回程门 → 目标房间玩家出生点", noBack[0] === 1 && noBack[1] === 1);
}

{
  const mapBlock = {
    kind: "scene3d",
    id: "b",
    room: { id: "r1" },
    controls: { move: "wasd" },
    objects: [],
    player: { geometry: "sphere", position: [3, 0, 4] },
    map: { rows: ["#", "."], legend: { "#": { geometry: "box" } } },
  } as unknown as Scene3dBlockT;
  const def = buildRoomDef(mapBlock);
  check(
    "buildRoomDef：有地图时中心是原点（parseGameMap 铺开约定）、spawn 取 player.position",
    def.center[0] === 0 && def.center[1] === 0 && def.spawn[0] === 3 && def.spawn[1] === 4,
  );

  const objBlock = {
    kind: "scene3d",
    id: "b",
    room: { id: "r1" },
    controls: { move: "wasd" },
    objects: [
      { geometry: "box", position: [-2, 0, 0] },
      { geometry: "box", position: [2, 0, 0] },
    ],
    player: { geometry: "sphere" },
  } as unknown as Scene3dBlockT;
  const def2 = buildRoomDef(objBlock);
  check(
    "buildRoomDef：无地图时中心取 objects 包围盒平均，spawn 缺省原点",
    def2.center[0] === 0 && def2.spawn[0] === 0 && def2.spawn[1] === 0,
  );
}
