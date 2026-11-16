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
  Scene3dDoorT,
  Scene3dMapT,
  Scene3dObjectT,
  Scene3dPlayerT,
  Scene3dRulesT,
} from "@/lib/chat/blocks-schema";
import type { WorldRoomDef } from "@/lib/game/world-session";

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
  // 地面永远不算障碍：plane 在本格式里就是"地面"（提示词也要求别标 solid，
  // 但模型经常标）。2D 碰撞没有高度概念，收进来就是把人**整块困在地板里**
  // ——线上"卡死在墙体"的另一个来源。要挡人请用 box 画墙。
  if (obj.geometry === "plane") return null;
  const s = obj.scale ?? 1;
  let hx: number;
  let hz: number;
  switch (obj.geometry) {
    case "box":
      hx = ((p.width ?? 1.2) / 2) * s;
      hz = ((p.depth ?? 1.2) / 2) * s;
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

/**
 * 与所有障碍的重叠深度之和（0 = 完全合法）。只用于**比较两个位置哪个更好**
 * （脱困选方向、移动时判断"有没有陷得更深"），不做精确碰撞。
 *
 * 单盒的深度取"沿 x 或 z 推到面外所需距离"的较小者——与 unstick 的候选
 * 推出方向同一套度量，比较才有意义。
 */
export function penetrationDepth(
  px: number,
  pz: number,
  r: number,
  obstacles: ObstacleBox[],
): number {
  let total = 0;
  for (const b of obstacles) {
    if (!circleHitsBox(px, pz, r, b)) continue;
    const dx = Math.min(px - (b.minX - r), b.maxX + r - px);
    const dz = Math.min(pz - (b.minZ - r), b.maxZ + r - pz);
    total += Math.max(0, Math.min(dx, dz));
  }
  return total;
}

/**
 * 推进一帧：pos → 新位置。
 *
 * 轴分离（先 x 后 z）：撞墙时另一轴照常移动，天然形成贴墙滑动。目标位置
 * 压进障碍时**滑到贴墙**（目标 = 障碍边界 ∓ 半径）而不是原地停住——隐形墙
 * 的体验很怪；贴墙位置若仍压进别的障碍（L 形夹角），整轴放弃。
 * dt 钳制 + 输入归一化（斜向不加速）+ bounds 圆形边界都在这里。
 */
/**
 * 脱困：把卡在障碍里的玩家推到最近的边界外（XZ 平面）。
 *
 * 为什么需要：轴分离移动只接受"候选位置不撞"的位移——**起点本身已经重叠**
 * 时，四个方向全被拒，玩家原地不动，看起来就是"卡死在墙里"。起点怎么会
 * 重叠：模型把 player.position 写在家具/墙里；或墙与家具叠成一条窄缝。
 * 线上真实反馈（"我的人物好像卡死在墙体了，我肯定点了"）就是它。
 *
 * 推出方向取四个面里**最近**的那个（最小平移），迭代 4 次——一次推出可能
 * 又压进相邻的盒子（两段墙的夹角），多推几次才收敛。
 */
export function unstick(pos: Vec2, r: number, obstacles: ObstacleBox[]): Vec2 {
  let { x, z } = pos;
  let best = penetrationDepth(x, z, r, obstacles);
  for (let iter = 0; iter < 8; iter++) {
    if (best <= 0) break;
    const box = obstacles.find((b) => circleHitsBox(x, z, r, b));
    if (!box) break;
    // 四个面各试一次：**只有深度真的变小才采纳**。窄缝（两件家具间距 <
    // 玩家直径）里"最近面"会把人推给对面那件——第一版就是这么来回弹、
    // 4 次用完还卡着。采纳条件保证单调下降，最坏情况原地不动，交给移动
    // 层的软碰撞（stepPlayer 允许"不加深重叠"的移动）把人沿缝挤出去。
    const cands = [
      { x: box.minX - r - CONTACT_EPS, z },
      { x: box.maxX + r + CONTACT_EPS, z },
      { x, z: box.minZ - r - CONTACT_EPS },
      { x, z: box.maxZ + r + CONTACT_EPS },
    ];
    let moved = false;
    for (const c of cands) {
      const d = penetrationDepth(c.x, c.z, r, obstacles);
      if (d < best - 1e-9) {
        x = c.x;
        z = c.z;
        best = d;
        moved = true;
        break;
      }
    }
    if (!moved) break;
  }
  return { x, z };
}

/** 线段 a→b 是否穿过矩形（slab 法）。用于判断"这块空地是不是真走得到"。 */
function segmentHitsBox(ax: number, az: number, bx: number, bz: number, b: ObstacleBox): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = bx - ax;
  const dz = bz - az;
  const axes: Array<[number, number, number, number]> = [
    [ax, dx, b.minX, b.maxX],
    [az, dz, b.minZ, b.maxZ],
  ];
  for (const [p, d, lo, hi] of axes) {
    if (Math.abs(d) < 1e-9) {
      if (p < lo || p > hi) return false;
      continue;
    }
    let tA = (lo - p) / d;
    let tB = (hi - p) / d;
    if (tA > tB) {
      const tmp = tA;
      tA = tB;
      tB = tmp;
    }
    t0 = Math.max(t0, tA);
    t1 = Math.min(t1, tB);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * 找最近的**合法出生点**：出生点压在障碍里（模型把 player.position 写在沙发上）
 * 时，从它向外做同心环采样，取第一个"不重叠、在活动半径内、且从锚点看得见"
 * 的位置。
 *
 * 为什么不用 unstick 直接推：最小平移会沿"最近的面"把人推到**墙外**——沙发
 * 紧贴墙时最近的面就是朝墙那一侧，线上表现是"出生就把人弹到房间外面"。视线
 * 检查（锚点=房间中心）保证落点在同一间屋里，而不是墙背后那块空地。
 */
export function findFreeSpot(
  pos: Vec2,
  r: number,
  obstacles: ObstacleBox[],
  opts: { anchor?: Vec2; bounds?: number } = {},
): Vec2 {
  if (penetrationDepth(pos.x, pos.z, r, obstacles) === 0) return { ...pos };
  // 锚点自己可能就压在茶几上（房间中心取 objects 平均位置，模型摆得偏时
  // 会落在家具里）：先把它推到最近空地，否则视线检查从家具内部出发，
  // 几乎每条线都"穿障碍"，采样全军覆没
  let anchor = opts.anchor;
  if (anchor && penetrationDepth(anchor.x, anchor.z, r, obstacles) > 0) {
    anchor = unstick(anchor, r, obstacles);
  }

  const legal = (c: Vec2) => {
    if (penetrationDepth(c.x, c.z, r, obstacles) > 0) return false;
    if (opts.bounds !== undefined && Math.hypot(c.x, c.z) > opts.bounds) return false;
    return true;
  };
  const visible = (c: Vec2) => {
    if (!anchor) return true;
    for (const b of obstacles) {
      if (segmentHitsBox(anchor.x, anchor.z, c.x, c.z, b)) return false;
    }
    return true;
  };

  // 两轮：先要"看得见"（同一间屋里的空地），全失败再退到"只要不重叠"。
  // 两级而不是一级，是因为家具密的房间可能找不到一条完全不被挡的视线，
  // 但绝不能因此回到 unstick 把人推到墙外。
  for (const strict of [true, false]) {
    for (let ring = 1; ring <= 14; ring++) {
      const rad = ring * 0.35;
      const n = Math.max(8, ring * 8);
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2;
        const c = { x: pos.x + Math.cos(a) * rad, z: pos.z + Math.sin(a) * rad };
        if (legal(c) && (!strict || visible(c))) return c;
      }
    }
  }
  // 附近全被占满（极窄的屋子）：宁可站到房间中心，也不要弹出墙外
  if (anchor && legal(anchor)) return { ...anchor };
  return unstick(pos, r, obstacles);
}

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

  // 先脱困再走：起点与障碍重叠时，下面的轴分离会拒绝一切位移（卡死）
  let { x, z } = unstick(pos, r, obstacles);
  // 软碰撞：候选位置的**重叠深度不比当前更深**就接受。
  //
  // 硬碰撞（"完全不重叠才许动"）有个无解局面：两件家具的间距小于玩家直径，
  // 人被夹在缝里，任何一轴的位移都仍然重叠——从此一步都走不了（线上第二次
  // 卡死就是这样）。改判"不加深"后，沿缝移动深度不变 → 允许移动 → 走到缝口
  // 自然出去；而正常站立（深度 0）时仍要求深度 0，不会因此穿墙。
  const depthAt = (px: number, pz: number) => penetrationDepth(px, pz, r, obstacles);
  // X 轴：候选位置 = (x + step·nx, z)
  if (nx !== 0) {
    const cand = x + step * nx;
    const ref = depthAt(x, z);
    if (depthAt(cand, z) <= ref + 1e-9) {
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
      if (depthAt(clamped, z) <= ref + 1e-9) x = clamped;
    }
  }
  // Z 轴：同构（用已更新的 x 判定，L 形夹角下两轴依次让位）
  if (nz !== 0) {
    const cand = z + step * nz;
    const ref = depthAt(x, z);
    if (depthAt(x, cand) <= ref + 1e-9) {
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
      if (depthAt(x, clamped) <= ref + 1e-9) z = clamped;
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

/* ------------------------- 跟随机位：视线不被墙截断 ------------------------- */

/** 相机注视的高度（与 PlayerNode 的 lookAt 一致）。 */
const CAMERA_EYE = 0.6;
/** 低于这个顶高的实体挡不住相机（沙发、茶几），不参与视线计算。 */
export const CAMERA_OCCLUDER_MIN_TOP = 1;
/** 视线越过遮挡体顶面的安全余量。 */
const CAMERA_CLEARANCE = 0.1;
/** 相机离玩家的最小水平距离：再近 lookAt 接近垂直、近裁剪面会切到角色。 */
export const CAMERA_MIN_DIST = 0.8;

/** 会挡视线的实体：XZ 投影 + 顶高（墙、高柜）。 */
export interface CameraOccluder extends ObstacleBox {
  top: number;
}

/**
 * 收集取景遮挡体：`solid` 且比玩家高的实体。
 *
 * 为什么必须**从实体算**而不是写死"房间墙高 1.5"：墙高是模型给的
 * （1.5 / 2 / 4 都见过），写死常量在高层房间里会退回"整屏一面灰墙"。
 */
export function collectCameraOccluders(objects: Scene3dObjectT[]): CameraOccluder[] {
  const out: CameraOccluder[] = [];
  for (const obj of objects) {
    if (obj.solid !== true) continue;
    const box = objectFootprint(obj);
    if (!box) continue;
    const { top } = bodyExtent(obj);
    if (top < CAMERA_OCCLUDER_MIN_TOP) continue;
    out.push({ ...box, top });
  }
  return out;
}

/**
 * 跟随相机的**水平后撤距离**：保证"玩家 → 相机"的视线不穿过任何遮挡体的顶面。
 *
 * 线上故障（2026-11-16 截图）：玩家走到南墙边，相机在 `z + dist` 处被推到墙外，
 * 视线从 7 米高降到 0.6 米的过程中，在墙的位置只剩 1.07 米——**低于 1.5 米的墙顶**
 * → 整屏被墙挡住。`deriveCameraRig` 只保证"相机比墙高"，没保证"视线比墙高"，
 * 而玩家越贴近墙，视线在墙处越低。
 *
 * 解法不是抬相机（贴墙时需要的仰角趋近 90°，会把画面拉成俯视图），而是**拉近**：
 * 相机离玩家越近，视线越陡，在墙处的高度越高。公式由相似三角形直接得出：
 *
 *   视线在墙内侧（距玩家 `gap`）的高度 = EYE + (gap / dz)·(height − EYE)
 *   要求 ≥ top + 余量  ⟹  dz ≤ gap · (height − EYE) / (top + 余量 − EYE)
 *
 * 只统计"玩家正后方那条走廊"的遮挡体（相机 x 与玩家 x 相同），所以侧墙、
 * 房间另一头的墙不会误触发；没有遮挡体时返回 `rig.dist`，默认观感不变。
 */
export function followCameraDistance(
  player: Vec2,
  rig: CameraRig,
  occluders: CameraOccluder[],
): number {
  if (occluders.length === 0) return rig.dist;
  const span = rig.height - CAMERA_EYE;
  if (span <= 0) return rig.dist;

  let dz = rig.dist;
  for (const o of occluders) {
    // 相机 x 恒等于玩家 x：只关心 x 走廊覆盖玩家的那些
    if (player.x < o.minX - 0.01 || player.x > o.maxX + 0.01) continue;
    const gap = o.minZ - player.z;
    if (gap <= 0) continue; // 在身后（或已越过）才有意义
    const need = o.top + CAMERA_CLEARANCE - CAMERA_EYE;
    if (need <= 0) continue;
    const maxDz = (gap * span) / need;
    dz = Math.min(dz, maxDz);
  }
  return Math.min(rig.dist, Math.max(dz, CAMERA_MIN_DIST));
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
  ctx: { obstacles: ObstacleBox[]; bounds?: number; anchor?: Vec2 },
): GameState {
  return {
    // 出生点可能被模型写在家具里：就近找个合法空地（不能直接推——会弹到墙外）
    pos: findFreeSpot(spawn, DEFAULT_PLAYER_RADIUS, ctx.obstacles, {
      anchor: ctx.anchor,
      bounds: ctx.bounds,
    }),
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

/* ------------------------- 门与世界（世界块方案 §三，批 1）-------------------------
 * 与上面的玩法引擎同纪律：纯函数、无 three / react、确定性——只是这里的
 * "结果"不是新状态，而是"哪扇门命中了 / 出生点在哪"这类判定值。
 */

/** 玩家中心与门位的触发距离：踩进圈内即传送（与收集判定的圆距约定同款）。 */
export const DOOR_TRIGGER_RADIUS = 1.0;

/** 靠近提示距离：圈内显示门的 label / 状态（虚掩、上锁）。 */
export const DOOR_HINT_RADIUS = 3.5;

/** 缺省出生点与回程门的偏移距离（沿"门 → 房间中心"方向）。 */
export const ENTRY_OFFSET = 1.5;

/** 命中门触发判定：返回距离最近且在半径内的门；没有则 null。 */
export function findDoorAt(
  pos: Vec2,
  doors: Scene3dDoorT[],
  radius = DOOR_TRIGGER_RADIUS,
): Scene3dDoorT | null {
  let best: Scene3dDoorT | null = null;
  let bestDist = radius;
  for (const door of doors) {
    const dist = Math.hypot(pos.x - door.at[0], pos.z - door.at[1]);
    if (dist <= bestDist) {
      bestDist = dist;
      best = door;
    }
  }
  return best;
}

/** 靠近提示：返回半径内最近的门与距离；没有则 null（渲染层的 hint 条用）。 */
export function nearestDoor(
  pos: Vec2,
  doors: Scene3dDoorT[],
  radius = DOOR_HINT_RADIUS,
): { door: Scene3dDoorT; dist: number } | null {
  let best: { door: Scene3dDoorT; dist: number } | null = null;
  for (const door of doors) {
    const dist = Math.hypot(pos.x - door.at[0], pos.z - door.at[1]);
    if (dist <= radius && (best === null || dist < best.dist)) {
      best = { door, dist };
    }
  }
  return best;
}

/**
 * 进入目标房间的出生点（spawnAt 缺省时的自动落点，方案 §2.2）：
 * 目标房间里有指回来的回程门 → 出生在门位朝房间中心方向偏移 ENTRY_OFFSET
 * （走进门的自然延续）；没有回程门 → 目标房间的玩家出生点（原点兜底）。
 */
export function entrySpawn(target: WorldRoomDef, fromRoomId: string): [number, number] {
  const back = target.doors.find((d) => d.to.room === fromRoomId);
  if (!back) return target.spawn;
  const dx = target.center[0] - back.at[0];
  const dz = target.center[1] - back.at[1];
  const len = Math.hypot(dx, dz);
  if (len < 1e-6) return [back.at[0], back.at[1]];
  return [back.at[0] + (dx / len) * ENTRY_OFFSET, back.at[1] + (dz / len) * ENTRY_OFFSET];
}
