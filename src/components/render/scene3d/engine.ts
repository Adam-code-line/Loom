/**
 * scene3d 可玩场景（G1 游戏块）的**无头引擎** —— 移动与碰撞的全部逻辑。
 *
 * 三条硬规矩（docs/游戏块能力方案.md §2.3）：
 *   1. 本文件**禁止 import three / react / 任何浏览器 API**：verify 直接
 *      import 它做输入序列断言，scene3d 渲染器只负责把它接到 useFrame 上。
 *   2. **确定性**：同一状态 + 同一输入 + 同一参数 → 同一结果（纯算术，
 *      不取随机、不读时钟；dt 钳制在引擎内完成）。
 *   3. 碰撞是 XZ 平面的「圆（玩家）- AABB（solid 障碍投影）」解析式滑动，
 *      G1 不引物理引擎（格子玩法用不到重力）。
 *
 * 命名约定：x/z 是水平面坐标（three 的 XZ 平面），y 只影响视觉高度，
 * 引擎完全不碰 y。
 */

import type {
  Scene3dMapT,
  Scene3dObjectT,
  Scene3dPlayerT,
  Scene3dRulesT,
} from "@/lib/chat/blocks-schema";

/** 水平面位置。 */
export interface Vec2 {
  x: number;
  z: number;
}

/** 障碍的 XZ 投影（轴对齐包围盒）。 */
export interface ObstacleBox {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

/** 单帧步长的钳制上限（秒）：后台标签页切回来时的巨大 delta 不能瞬移玩家。 */
export const MAX_STEP_DT = 0.1;

/**
 * 接触余量：贴合位置 = 障碍边界 − 半径 − EPS。不加它会撞上一个经典浮点坑——
 * 贴墙位置与边界的距离在浮点下"刚好还压进去一点点"（dx² 比 r² 大在最后
 * 两位有效数字上），于是贴合判定永远失败、玩家整帧定在原地。1e-6 在游戏
 * 尺度（单位=米）下不可见。
 */
export const CONTACT_EPS = 1e-6;

/** 玩家默认碰撞半径（与渲染器默认几何 sphere radius 0.45 一致，稍收让贴墙更顺）。 */
export const DEFAULT_PLAYER_RADIUS = 0.45;

/* ------------------------- footprint（声明 → 包围盒） ------------------------- */

/** 玩家碰撞半径：按几何体参数取水平截面尺寸，缺省值与渲染器默认几何一致。 */
export function playerRadius(player?: Scene3dPlayerT): number {
  const p = player?.params ?? {};
  switch (player?.geometry) {
    case "box":
      return Math.min(p.width ?? 0.8, p.depth ?? 0.8) / 2;
    case "cylinder":
      return p.radius ?? 0.45;
    default:
      return p.radius ?? DEFAULT_PLAYER_RADIUS;
  }
}

/**
 * 一个对象的 XZ 投影包围盒；**只看 solid 标记**——非 solid 对象（装饰、
 * 地面 plane）不参与碰撞。半径缺省与 SceneCanvas 的 objectExtent 同一套
 * 约定，但这里是纯函数，不依赖 three。
 */
export function objectFootprint(obj: Scene3dObjectT): ObstacleBox | null {
  if (!obj.solid) return null;
  const p = obj.params ?? {};
  const s = obj.scale ?? 1;
  let hx: number;
  let hz: number;
  switch (obj.geometry) {
    case "box":
      hx = ((p.width ?? 1.2) / 2) * s;
      hz = ((p.depth ?? 1.2) / 2) * s;
      break;
    case "plane":
      hx = ((p.width ?? 3) / 2) * s;
      hz = ((p.height ?? 3) / 2) * s;
      break;
    case "cylinder":
    case "cone":
      hx = hz = (p.radius ?? 0.6) * s;
      break;
    case "torus":
    case "knot":
      hx = hz = ((p.radius ?? 1) + (p.tube ?? 0.35)) * s;
      break;
    default:
      hx = hz = (p.radius ?? 0.8) * s;
  }
  const [x, , z] = obj.position ?? [0, 0, 0];
  return { minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz };
}

/** 收集场景全部障碍（solid 对象的投影）。 */
export function collectObstacles(objects: Scene3dObjectT[]): ObstacleBox[] {
  return objects.flatMap((obj) => {
    const box = objectFootprint(obj);
    return box ? [box] : [];
  });
}

/* ------------------------- 移动与碰撞 ------------------------- */

/** 圆心是否压进包围盒（相切不算压入——贴墙站定是合法状态）。 */
function circleHitsBox(px: number, pz: number, r: number, b: ObstacleBox): boolean {
  const cx = Math.min(Math.max(px, b.minX), b.maxX);
  const cz = Math.min(Math.max(pz, b.minZ), b.maxZ);
  const dx = px - cx;
  const dz = pz - cz;
  return dx * dx + dz * dz < r * r;
}

function hitsAny(px: number, pz: number, r: number, obstacles: ObstacleBox[]): boolean {
  return obstacles.some((b) => circleHitsBox(px, pz, r, b));
}

/**
 * 推进一帧：pos → 新位置。
 *
 * 轴分离（先 x 后 z）：撞墙时另一轴照常移动，天然形成贴墙滑动。目标位置
 * 压进障碍时**滑到贴墙**（目标 = 障碍边界 ∓ 半径）而不是原地停住——隐形墙
 * 的体验很怪；贴墙位置若仍压进别的障碍（L 形夹角），整轴放弃。
 * dt 钳制 + 输入归一化（斜向不加速）+ bounds 圆形边界都在这里。
 */
export function stepPlayer(
  pos: Vec2,
  input: { x: number; z: number },
  dt: number,
  speed: number,
  obstacles: ObstacleBox[],
  bounds?: number,
): Vec2 {
  const step = Math.min(Math.max(dt, 0), MAX_STEP_DT) * speed;
  // 归一化：斜向输入的模长钳到 1，否则斜走比直走快 √2 倍。
  const len = Math.hypot(input.x, input.z);
  const nx = len > 1 ? input.x / len : input.x;
  const nz = len > 1 ? input.z / len : input.z;
  const r = DEFAULT_PLAYER_RADIUS;

  let { x, z } = pos;
  // X 轴：候选位置 = (x + step·nx, z)
  if (nx !== 0) {
    const cand = x + step * nx;
    if (!hitsAny(cand, z, r, obstacles)) {
      x = cand;
    } else {
      let clamped = cand;
      for (const b of obstacles) {
        if (circleHitsBox(cand, z, r, b)) {
          clamped =
            nx > 0
              ? Math.min(clamped, b.minX - r - CONTACT_EPS)
              : Math.max(clamped, b.maxX + r + CONTACT_EPS);
        }
      }
      if (!hitsAny(clamped, z, r, obstacles)) x = clamped;
    }
  }
  // Z 轴：同构（用已更新的 x 判定，L 形夹角下两轴依次让位）
  if (nz !== 0) {
    const cand = z + step * nz;
    if (!hitsAny(x, cand, r, obstacles)) {
      z = cand;
    } else {
      let clamped = cand;
      for (const b of obstacles) {
        if (circleHitsBox(x, cand, r, b)) {
          clamped =
            nz > 0
              ? Math.min(clamped, b.minZ - r - CONTACT_EPS)
              : Math.max(clamped, b.maxZ + r + CONTACT_EPS);
        }
      }
      if (!hitsAny(x, clamped, r, obstacles)) z = clamped;
    }
  }
  // 活动半径：以原点为圆心的 XZ 圆。越界回退触发的那一轴（从界内斜着挤
  // 出界时另一轴的分量是合法的，保留它 = 贴边滑动）；本来就在界外（schema
  // 已拦出生点越界，这里兜底）则整帧不动。
  if (bounds !== undefined && Math.hypot(x, z) > bounds) {
    if (Math.hypot(x, pos.z) <= bounds) z = pos.z;
    else if (Math.hypot(pos.x, z) <= bounds) x = pos.x;
    else {
      x = pos.x;
      z = pos.z;
    }
  }
  return { x, z };
}

/**
 * 默认玩家声明：controls 写了但没给 player 时渲染器用这份缺省
 * （schema 的 default 只在 Zod parse 时生效，渲染层拿到的是**没经过
 * parse 的流式 payload**，所以缺省必须在这里再给一次——与 schema 数值
 * 保持一致，两边都别改）。
 */
export function defaultPlayer(): NonNullable<Scene3dPlayerT> {
  return { geometry: "sphere", params: { radius: 0.45 }, color: "brand" };
}

/* ------------------------- 相机机位（按场景尺度派生） ------------------------- */

/** 跟随机位：相机在玩家的后上方（俯视越过墙体）。 */
export interface CameraRig {
  height: number;
  dist: number;
}

/** 单个实体的水平半宽 / 顶部高度（相机取景估算用，与 footprint 同源约定）。 */
function bodyExtent(obj: Scene3dObjectT): { hx: number; hz: number; top: number } {
  const p = obj.params ?? {};
  const s = obj.scale ?? 1;
  const [x, y] = obj.position ?? [0, 0, 0];
  void x;
  switch (obj.geometry) {
    case "box": {
      const hx = ((p.width ?? 1.2) / 2) * s;
      const hz = ((p.depth ?? 1.2) / 2) * s;
      return { hx, hz, top: y + ((p.height ?? 1.2) / 2) * s };
    }
    case "cylinder":
    case "cone": {
      const r = (p.radius ?? 0.6) * s;
      return { hx: r, hz: r, top: y + ((p.height ?? 1.5) / 2) * s };
    }
    case "torus":
    case "knot": {
      const r = ((p.radius ?? 1) + (p.tube ?? 0.35)) * s;
      return { hx: r, hz: r, top: y + r };
    }
    case "plane":
      return { hx: ((p.width ?? 3) / 2) * s, hz: ((p.height ?? 3) / 2) * s, top: y };
    default: {
      const r = (p.radius ?? 0.8) * s;
      return { hx: r, hz: r, top: y + r };
    }
  }
}

/**
 * 相机机位**必须由场景尺度派生**，不能写死常量。
 *
 * 这里踩过一次真故障：跟随机位写死成「玩家后上方 5.2 个单位」，模型产出的
 * 是一间 12×12、墙高 4 米的房间，玩家出生在 z=3 —— 于是相机落在 z=8.2，
 * **跑到墙外顶着墙心看**，整屏是一面灰墙，用户看到的就是"生成了但画面空白"。
 *
 * 规则：
 *   - 跨度只按**实体**算（plane 通常是地面，24×24 拿它算会把机位退到天上）；
 *   - 高度必须**高于最高障碍**（墙体），否则俯视被墙挡住；
 *   - follow 比 topdown 更近更低，但仍然在墙顶之上（G1 先保证"能看见"，
 *     低角度被墙遮的代价是用户以为没生成）。
 */
export function deriveCameraRig(
  objects: Scene3dObjectT[],
  camera: "topdown" | "follow",
): CameraRig {
  let reach = 0;
  let top = 0;
  for (const obj of objects) {
    if (obj.geometry === "plane") continue; // 地面不参与跨度（见上）
    const { hx, hz, top: t } = bodyExtent(obj);
    const [x, , z] = obj.position ?? [0, 0, 0];
    reach = Math.max(reach, Math.hypot(Math.abs(x) + hx, Math.abs(z) + hz));
    top = Math.max(top, t);
  }
  // 小场景（一个球、一块石头）也要有可玩的机位，给下限。
  const base = Math.max(reach, 3);
  const height = Math.max(top + base * 0.8, 4.2);
  const dist = Math.max(base * (camera === "follow" ? 0.8 : 1.1), 3.5);
  return { height, dist };
}

/* ------------------------- 地图字符画展开（G2 批 a） ------------------------- */

/**
 * 格子地图 → 实体列表：体素「字符画 + 图例」的关卡版（方案 §2.2 / §8.1）。
 *
 * 宽容策略与体素一致（§五.1）：行尾短缺 → 右侧空；图例外字符 → 当空位；
 * 结构级越界（行数/行宽/非空格数）已由 schema 拦截，这里不再重复。
 *
 * 坐标约定：**地图以 XZ 原点为中心铺开**——列 c → x = (c − (cols−1)/2)·cell，
 * 行 r → z = (r − (rows−1)/2)·cell（第一行在北面，z 负方向）。居中而不是
 * 像 voxel 那样从 origin 起铺，是因为玩家出生点写 [0,0,0] 附近天然就在场内，
 * 模型不用做任何坐标换算（这也是 schema describe 里承诺的行为）。
 * 短行不重对齐：列号统一按全图最大列宽算，各行的同一列永远在同一 x 上，
 * 墙不会因某行短一格而错位。
 */
export function parseGameMap(map: Scene3dMapT): Scene3dObjectT[] {
  const cell = map.cell ?? 1;
  const cols = Math.max(1, ...map.rows.map((r) => r.length));
  const out: Scene3dObjectT[] = [];
  for (let r = 0; r < map.rows.length; r++) {
    const row = map.rows[r]!;
    for (let c = 0; c < row.length; c++) {
      const ch = row[c]!;
      if (ch === "." || ch === " ") continue;
      const tpl = map.legend[ch];
      if (!tpl) continue; // 图例外字符：当空位忽略（宽容策略）
      out.push({
        ...tpl,
        position: [
          (c - (cols - 1) / 2) * cell,
          defaultEntityY(tpl),
          (r - (map.rows.length - 1) / 2) * cell,
        ],
      });
    }
  }
  return out;
}

/** 实体的默认视觉高度：贴在地面上（与 PlayerNode 的 y 约定同源）。 */
function defaultEntityY(tpl: Omit<Scene3dObjectT, "position">): number {
  const p = tpl.params ?? {};
  switch (tpl.geometry) {
    case "sphere":
      return p.radius ?? 0.8;
    case "box":
      return (p.height ?? 1.2) / 2;
    case "cylinder":
    case "cone":
      return (p.height ?? 1.5) / 2;
    default:
      return 0; // plane 贴地；torus/knot 视觉上 0 也可接受
  }
}

/** 地图铺开后的 XZ 矩形范围（外接所有格子）。 */
export interface RectBounds {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
}

export function gameMapBounds(map: Scene3dMapT): RectBounds {
  const cell = map.cell ?? 1;
  const cols = Math.max(1, ...map.rows.map((r) => r.length));
  const hw = (cols * cell) / 2;
  const hh = (map.rows.length * cell) / 2;
  return { minX: -hw, maxX: hw, minZ: -hh, maxZ: hh };
}

/**
 * 地图外圈的**隐形墙**：4 个紧贴矩形外缘的障碍盒（厚度 0.5，不占玩地）。
 * 模型忘画边界墙时玩家也出不了场；模型画了边界墙则双重防护，无副作用。
 * 贴边滑动白拿现成的轴分离 AABB 逻辑（G1 欠账 §七.3 由此了结——地图玩法
 * 的边界是矩形，比圆形 bounds 的"整轴回退"更自然）。
 */
export function rectWalls(rect: RectBounds): ObstacleBox[] {
  const t = 0.5;
  return [
    // 北（z 负方向）
    { minX: rect.minX - t, maxX: rect.maxX + t, minZ: rect.minZ - t, maxZ: rect.minZ },
    // 南
    { minX: rect.minX - t, maxX: rect.maxX + t, minZ: rect.maxZ, maxZ: rect.maxZ + t },
    // 西
    { minX: rect.minX - t, maxX: rect.minX, minZ: rect.minZ - t, maxZ: rect.maxZ + t },
    // 东
    { minX: rect.maxX, maxX: rect.maxX + t, minZ: rect.minZ - t, maxZ: rect.maxZ + t },
  ];
}

/* ------------------------- 游戏状态机（G2 批 b） ------------------------- */

/**
 * 玩法实体（collectible / hazard）：id 是它在世界对象列表里的序号，
 * 渲染层用它过滤"已收集"的对象（隐藏消失的收集物）。
 */
export interface GameEntityState {
  id: number;
  x: number;
  z: number;
  r: number;
  kind: "collectible" | "hazard";
  value: number; // collectible 的分值；hazard 恒 0
}

export type GameStatus = "playing" | "won" | "lost";

export interface GameState {
  pos: Vec2;
  score: number;
  status: GameStatus;
  /** 存活实体（收集掉的会被移出；hazard 只有在判负那一帧才可能离开）。 */
  remaining: GameEntityState[];
  /** 限时倒数（秒）；null = 不限时。暂停时不走 stepGame，自然冻结。 */
  timeLeft: number | null;
  elapsed: number;
  /** 以下为世界常量，create 时定格、step 时只读不克隆（obstacles 复用引用）。 */
  obstacles: ObstacleBox[];
  bounds?: number;
  winScore?: number;
  winCollectAll: boolean;
}

/** 抽取场景里全部玩法实体（id = 在 objects 里的序号，渲染层据此隐藏）。 */
export function collectGameEntities(objects: Scene3dObjectT[]): GameEntityState[] {
  const out: GameEntityState[] = [];
  for (let i = 0; i < objects.length; i++) {
    const obj = objects[i]!;
    if (obj.collectible === undefined && obj.hazard !== true) continue;
    const p = obj.params ?? {};
    const r =
      obj.geometry === "sphere"
        ? (p.radius ?? 0.8)
        : obj.geometry === "box"
          ? Math.min(p.width ?? 1.2, p.depth ?? 1.2) / 2
          : obj.geometry === "plane"
            ? 0
            : (p.radius ?? 0.6);
    out.push({
      id: i,
      x: obj.position?.[0] ?? 0,
      z: obj.position?.[2] ?? 0,
      r,
      kind: obj.hazard === true ? "hazard" : "collectible",
      value: obj.hazard === true ? 0 : (obj.collectible ?? 0),
    });
  }
  return out;
}

export function createGameState(
  spawn: Vec2,
  entities: GameEntityState[],
  rules: Scene3dRulesT,
  ctx: { obstacles: ObstacleBox[]; bounds?: number },
): GameState {
  return {
    pos: { ...spawn },
    score: 0,
    status: "playing",
    remaining: entities.map((e) => ({ ...e })),
    timeLeft: rules.timeLimit ?? null,
    elapsed: 0,
    obstacles: ctx.obstacles,
    bounds: ctx.bounds,
    winScore: rules.win.score,
    winCollectAll: rules.win.collectAll === true,
  };
}

/**
 * 推进一帧：移动（复用 stepPlayer 的轴分离滑动）→ 收集/危险判定 → 限时 → 胜负。
 * 纯函数：返回新状态，原状态不动（回归断言的前提）；remaining 在无实体
 * 离场时复用原引用，渲染层可以靠引用变化省重渲染。
 * 终局（won/lost）后返回**同一引用**——调用方靠它识别"已冻结"，停止派发更新。
 */
export function stepGame(
  state: GameState,
  input: { x: number; z: number },
  dt: number,
  speed: number,
): GameState {
  if (state.status !== "playing") return state;
  const dtc = Math.min(Math.max(dt, 0), MAX_STEP_DT);
  const pos = stepPlayer(state.pos, input, dt, speed, state.obstacles, state.bounds);

  // 收集 / 危险判定：圆-圆距离（玩家半径 + 实体半径，相切不触发——与贴墙
  // 站定合法的语义一致）。
  let score = state.score;
  let status: GameStatus = "playing";
  const remaining: GameEntityState[] = [];
  let removed = false;
  for (const e of state.remaining) {
    const d = Math.hypot(pos.x - e.x, pos.z - e.z);
    if (d < DEFAULT_PLAYER_RADIUS + e.r - CONTACT_EPS) {
      removed = true;
      if (e.kind === "hazard") {
        status = "lost";
      } else {
        score += e.value;
      }
      continue;
    }
    remaining.push(e);
  }

  // 限时：倒数到 0 判负（同一帧先摸到 hazard 的判负优先——死亡比压哨得分
  // 更符合直觉）。
  let timeLeft = state.timeLeft;
  let elapsed = state.elapsed + dtc;
  if (timeLeft !== null) {
    const next = timeLeft - dtc;
    // 浮点累减尾差：50 次 0.1 累减会剩 ~1e-16，直接判 === 0 永远不成立——
    // ≤1e-9 视为到点（游戏尺度下不可感知）。
    timeLeft = next <= 1e-9 ? 0 : next;
    if (timeLeft === 0 && status === "playing") status = "lost";
  }

  // 胜利判定（只在没判负时）：分数达标或收集全清。
  if (status === "playing") {
    if (state.winScore !== undefined && score >= state.winScore) status = "won";
    else if (
      state.winCollectAll &&
      !remaining.some((e) => e.kind === "collectible")
    ) {
      status = "won";
    }
  }

  return {
    ...state,
    pos,
    score,
    status,
    remaining: removed ? remaining : state.remaining,
    timeLeft,
    elapsed,
  };
}
