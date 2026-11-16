"use client";

import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type KeyboardEvent as ReactKeyboardEvent } from "react";
import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  type Group,
  type Mesh,
  PlaneGeometry,
  Vector3,
} from "three";

import type {
  Scene3dBlockT,
  Scene3dControlsT,
  Scene3dDoorT,
  Scene3dObjectT,
  Scene3dPlayerT,
  VoxelStructureT,
} from "@/lib/chat/blocks-schema";
import {
  collectCameraOccluders,
  collectGameEntities,
  collectObstacles,
  createGameState,
  defaultPlayer,
  deriveCameraRig,
  entrySpawn,
  findDoorAt,
  findFreeSpot,
  followCameraDistance,
  gameMapBounds,
  nearestDoor,
  parseGameMap,
  playerRadius,
  rectWalls,
  stepGame,
  stepPlayer,
  unstick,
  type CameraOccluder,
  type CameraRig,
  type GameStatus,
  type GameState,
  type Vec2,
} from "./engine";
import {
  addBag,
  bagCount,
  buildRoomDef,
  ensureWorld,
  getRegistryVersion,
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
  type WorldRoomDef,
  type WorldState,
  type WorldSurface,
} from "@/lib/game/world-session";
import { buildVoxelGeometries, expandVoxelStructure, type VoxelMeshData } from "@/lib/chat/voxel";
import { resolveScene3dColor } from "@/lib/theme/scene3d";
import { logEvent } from "@/lib/observability";
import { useBlockContext } from "../block-context";

/**
 * scene3d 的真正画布 —— three / R3F / drei 的唯一聚居地。
 *
 * 本文件只允许被 `Scene3dBlock.tsx` 经 `next/dynamic` 加载（加载硬规矩，见
 * `docs/Three.js三维能力方案.md` §1.2）：three 进独立 chunk，块不出现就不下载。
 *
 * 交互从 BlockContext 探测，不假设自己在对话流里：
 *   - 对话页（canAsk=true）→ 点击对象以用户身份追问；
 *   - 文档页（canAsk=false, canPatch=true）/ 分享页（INERT）→ 自动退化纯展示，
 *     OrbitControls 是纯客户端交互，不受影响。
 */

/** 几何体参数 → three 构造参数。缺省字段用默认值（模型只需写它关心的）。 */
function Geometry({ obj }: { obj: Scene3dObjectT }) {
  const p = obj.params ?? {};
  switch (obj.geometry) {
    case "box":
      return <boxGeometry args={[p.width ?? 1.2, p.height ?? 1.2, p.depth ?? 1.2]} />;
    case "sphere":
      return <sphereGeometry args={[p.radius ?? 0.8, 32, 16]} />;
    case "cylinder":
      return <cylinderGeometry args={[p.radiusTop ?? 0.5, p.radiusBottom ?? 0.5, p.height ?? 1.5, 32]} />;
    case "cone":
      return <coneGeometry args={[p.radius ?? 0.6, p.height ?? 1.4, 32]} />;
    case "torus":
      return <torusGeometry args={[p.radius ?? 1, p.tube ?? 0.35, 16, 64]} />;
    case "knot":
      return <torusKnotGeometry args={[p.radius ?? 0.9, p.tube ?? 0.3]} />;
    case "plane":
      // segmentsX/Y：细分网格。plane 原语默认 1×1 段是刚体平面，想要整面
      // 波动（wave 动画做顶点位移）必须给细分；不写则维持最省的 1×1。
      return (
        <planeGeometry
          args={[p.width ?? 3, p.height ?? 3, p.segmentsX ?? 1, p.segmentsY ?? 1]}
        />
      );
  }
}

/** 几何体的中文名：进追问文案（"场景里的「太阳」（球体）…"），模型看得懂。 */
const GEOMETRY_LABEL = {
  box: "长方体",
  sphere: "球体",
  cylinder: "圆柱",
  cone: "圆锥",
  torus: "圆环",
  knot: "环结",
  plane: "平面",
} as const;

/** 追问悬浮门控：指针停留满这个时长才算"有意追问"，此前的点击一律忽略。 */
const ASK_HOVER_MS = 500;

/**
 * 追问交互的三道闸（真故障驱动：小房间场景家具占比大，鼠标一压上就点击
 * 会把用户从游戏里拽出去——ask 会聚焦输入框、容器失焦即暂停）：
 *
 *   1. `clickable`（环境闸）：canAsk + 有名字 + 场景允许（可玩场景进行中关闭）；
 *   2. **悬浮门控**（本 hook）：悬停 ≥ ASK_HOVER_MS 才"上膛"（高亮 + pointer
 *      光标），上膛前的点击忽略不计——路过的指针、点完就走的点击都不追问；
 *   3. 点击时再查一次 armed（状态在重渲染间保持最新）。
 */
function useAskHover(
  clickable: boolean,
  armedCountRef?: React.RefObject<number>,
  resetKey?: unknown,
) {
  const [armed, setArmed] = useState(false);
  /** 与 state 同步的本地值：disarm/卸载兜底要读它，读 state 会拿到旧闭包值。 */
  const armedLocal = useRef(false);
  const timer = useRef(0);
  /** 上一个 pointermove 的位置：判断"有没有动"（静止才算悬停）。 */
  const lastPos = useRef<{ x: number; y: number } | null>(null);

  const setBoth = useCallback(
    (next: boolean) => {
      armedLocal.current = next;
      setArmed(next);
      if (armedCountRef) {
        // 用**计数**而不是布尔：场景里多个对象各自独立上膛/解除，指针从一个
        // 对象移到另一个时，前一个的解除不能把后一个的上膛抹掉——布尔版
        // 实测就是这个毛病（指针到盒子上后，地板 onPointerOut 把标志清成 false，
        // 容器于是照常聚焦、追问资格当场消失）。
        armedCountRef.current = Math.max(0, (armedCountRef.current ?? 0) + (next ? 1 : -1));
      }
    },
    [armedCountRef],
  );

  const disarm = useCallback(() => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = 0;
    }
    if (armedLocal.current) {
      setBoth(false);
      document.body.style.cursor = "auto";
    }
  }, [setBoth]);

  // 失去可点资格（可玩场景开始进行 / 环境降级）→ 立即撤计时器与高亮
  useEffect(() => {
    if (!clickable) disarm();
  }, [clickable, disarm]);

  // 游戏状态翻转（开始 / 暂停 / 继续）→ 门控清零：暂停那一刻指针恰好静止在
  // 家具上时，不该把"上一局积累的悬停"带过来，否则按 Esc 后随手一点就追问。
  useEffect(() => {
    disarm();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- resetKey 是信号，不是依赖
  }, [resetKey]);

  // 卸载兜底：计时器清掉；已上膛的要把计数还回去，否则容器再也不聚焦（游戏卡死）
  useEffect(
    () => () => {
      if (timer.current) window.clearTimeout(timer.current);
      if (armedLocal.current) {
        armedLocal.current = false;
        if (armedCountRef) {
          armedCountRef.current = Math.max(0, (armedCountRef.current ?? 0) - 1);
        }
      }
    },
    [armedCountRef],
  );

  /** 静止计时开始：任何移动都会重置它（见 onPointerMove）。 */
  const startCountdown = useCallback(() => {
    disarm();
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      setBoth(true);
      document.body.style.cursor = "pointer";
    }, ASK_HOVER_MS);
  }, [disarm, setBoth]);

  return {
    armed,
    onPointerOver: clickable ? startCountdown : undefined,
    onPointerOut: clickable ? disarm : undefined,
    /**
     * 指针一移动就重新计时。地板这类铺满视野的平面"永远在指针下面"，
     * 只靠 pointerOut 解除的话，上膛状态会一直挂着——用户随便挪一下鼠标
     * 再点也会追问（与"容易点到"的原始抱怨一模一样）。语义定为
     * **静止悬停** ≥ ASK_HOVER_MS，移动阈值 4px 容忍手抖。
     */
    onPointerMove: clickable
      ? (e: { clientX: number; clientY: number }) => {
          const last = lastPos.current;
          lastPos.current = { x: e.clientX, y: e.clientY };
          if (!last) return;
          if (Math.hypot(e.clientX - last.x, e.clientY - last.y) < 4) return;
          if (armedLocal.current || timer.current) startCountdown();
        }
      : undefined,
  };
}

function ObjectNode({
  obj,
  index,
  interactive = true,
  armedCountRef,
  resetKey,
}: {
  obj: Scene3dObjectT;
  index: number;
  /** 场景闸：可玩场景进行中传 false——那时点击属于游戏，追问整体让路。 */
  interactive?: boolean;
  /** 上膛计数外溢给容器：有对象上膛时的点击不该被"聚焦继续游戏"抢走。 */
  armedCountRef?: React.RefObject<number>;
  /** 游戏状态信号：翻转时清掉上膛（暂停那一刻的悬停不该被继承）。 */
  resetKey?: unknown;
}) {
  const ctx = useBlockContext();
  const group = useRef<Group>(null);
  const mesh = useRef<Mesh>(null);
  const clock = useRef(0);
  const color = resolveScene3dColor(obj.color, index);

  const clickable = ctx.canAsk && Boolean(obj.name) && interactive;
  const hover = useAskHover(clickable, armedCountRef, resetKey);

  const base = obj.position ?? [0, 0, 0];

  // 内置动画在 useFrame 里手写（方案 §1.1：不为这几行引动画库）。
  // animation 支持组合数组（schema 的 union）：orbit 只动 x/z、float 只动
  // y、spin 只动 rotation.y，三者正交，逐个施加即天然叠加。
  useFrame((_, delta) => {
    const g = group.current;
    if (!g || !obj.animation) return;
    const anims = Array.isArray(obj.animation) ? obj.animation : [obj.animation];
    if (anims.length === 0) return;
    clock.current += delta;
    for (const anim of anims) {
      if (anim === "spin") {
        g.rotation.y += delta * 0.8;
      } else if (anim === "float") {
        // 相位由**位置**决定（x+z 线性叠加）而不是序号：多对象 float 时
        // 自动排成空间行波——"浮动"从集体同步变成织物般的起伏，任何网格
        // 声明都免费获得波场；单对象 float 行为不变（相位对单个无意义）。
        const phase = (base[0] + base[2]) * 0.9;
        g.position.y = base[1] + Math.sin(clock.current * 1.2 + phase) * 0.15;
      } else if (anim === "orbit") {
        // 绕原点公转：半径与初始相位取自 position，只动 x/z，不改 y。
        const radius = Math.hypot(base[0], base[2]);
        const phase = Math.atan2(base[2], base[0]) + clock.current * 0.5;
        g.position.x = Math.cos(phase) * radius;
        g.position.z = Math.sin(phase) * radius;
      } else if (anim === "wave") {
        // plane 专属：整面顶点位移——以对象局部平面坐标做径向正弦波
        // （sin(r·freq − t)，波峰从中心向外传）。位移直接覆写 z 不累加，
        // 每帧从原始平面形状出发；法线重算保证光照随波流动。
        const geo = mesh.current?.geometry;
        if (geo instanceof PlaneGeometry) {
          const pos = geo.attributes.position;
          const amp = obj.params?.waveAmp ?? 0.4;
          const freq = obj.params?.waveFreq ?? 1.2;
          for (let i = 0; i < pos.count; i++) {
            const x = pos.getX(i);
            const y = pos.getY(i);
            pos.setZ(i, amp * Math.sin(Math.hypot(x, y) * freq - clock.current * 1.5));
          }
          pos.needsUpdate = true;
          geo.computeVertexNormals();
        }
      }
    }
  });

  return (
    <group
      ref={group}
      position={[base[0], base[1], base[2]]}
      rotation={obj.rotation ?? [0, 0, 0]}
      scale={obj.scale ?? 1}
      onClick={
        clickable
          ? (e) => {
              e.stopPropagation();
              // 悬浮未满门控时长 → 视为误触（路过、点完就走），不追问不跳出
              if (!hover.armed) return;
              ctx.ask(
                `场景里的「${obj.name}」（${GEOMETRY_LABEL[obj.geometry]}）是什么？展开讲讲它的作用`,
              );
            }
          : undefined
      }
      onPointerOver={hover.onPointerOver}
      onPointerOut={hover.onPointerOut}
      onPointerMove={hover.onPointerMove}
    >
      <mesh ref={mesh}>
        <Geometry obj={obj} />
        <meshStandardMaterial
          color={color}
          emissive={hover.armed ? color : undefined}
          emissiveIntensity={hover.armed ? 0.35 : 0}
          transparent={obj.opacity !== undefined}
          opacity={obj.opacity ?? 1}
          wireframe={obj.wireframe ?? false}
          // plane 默认单面，翻到背面就消失了；统一双面省得模型操心。
          side={obj.geometry === "plane" ? DoubleSide : undefined}
        />
      </mesh>
    </group>
  );
}

// === 体素结构渲染（docs/scene3d体素结构扩展方案.md §2，P2 合并网格）══════

/**
 * 单个材料分组的合并网格：面剔除 + voxel AO 已在 voxel.ts 烘焙成
 * BufferGeometry 数据（顶点色 = 图例色 × AO 明暗），这里只负责装载与交互。
 * 对比 P1 的 InstancedMesh：AO 需要逐顶点明暗，实例网格共享一份几何体
 * 做不到；换合并网格后三角形数也更少（只画暴露面）。
 */
function VoxelGroup({
  data,
  colorName,
  name,
  structureName,
  fallbackIndex,
  interactive = true,
  armedCountRef,
  resetKey,
}: {
  data: VoxelMeshData;
  colorName: string;
  name?: string;
  structureName?: string;
  fallbackIndex: number;
  /** 场景闸：可玩场景进行中传 false——那时点击属于游戏，追问整体让路。 */
  interactive?: boolean;
  /** 上膛计数外溢给容器：有对象上膛时的点击不该被"聚焦继续游戏"抢走。 */
  armedCountRef?: React.RefObject<number>;
  /** 游戏状态信号：翻转时清掉上膛（暂停那一刻的悬停不该被继承）。 */
  resetKey?: unknown;
}) {
  const ctx = useBlockContext();
  const color = resolveScene3dColor(colorName, fallbackIndex);

  const geometry = useMemo(() => {
    const g = new BufferGeometry();
    g.setAttribute("position", new Float32BufferAttribute(data.positions, 3));
    g.setAttribute("normal", new Float32BufferAttribute(data.normals, 3));
    g.setAttribute("color", new Float32BufferAttribute(data.colors, 3));
    g.setIndex(data.indices);
    return g;
  }, [data]);

  // 经 prop 挂上去的 geometry R3F 不会自动 dispose，换组/卸载时手动释放
  useEffect(() => () => geometry.dispose(), [geometry]);

  const clickable = ctx.canAsk && Boolean(name) && interactive;
  const hover = useAskHover(clickable, armedCountRef, resetKey);

  return (
    <mesh
      geometry={geometry}
      onClick={
        clickable
          ? (e) => {
              e.stopPropagation();
              // 悬浮未满门控时长 → 视为误触（路过、点完就走），不追问不跳出
              if (!hover.armed) return;
              ctx.ask(
                `结构「${structureName ?? "体素结构"}」里的「${name}」（${data.blocks} 块）是什么？展开讲讲它的作用`,
              );
            }
          : undefined
      }
      onPointerOver={hover.onPointerOver}
      onPointerOut={hover.onPointerOut}
      onPointerMove={hover.onPointerMove}
    >
      {/* vertexColors：AO 明暗在顶点色里，材质色保持默认白（乘法基） */}
      <meshStandardMaterial
        vertexColors
        emissive={hover.armed ? color : undefined}
        emissiveIntensity={hover.armed ? 0.35 : 0}
      />
    </mesh>
  );
}

/** 一个体素结构：合并网格纯函数一次出全部分组，逐组装载。 */
function VoxelStructureNode({
  structure,
  index,
  interactive = true,
  armedCountRef,
  resetKey,
}: {
  structure: VoxelStructureT;
  index: number;
  /** 场景闸：可玩场景进行中传 false——那时点击属于游戏，追问整体让路。 */
  interactive?: boolean;
  /** 上膛计数外溢给容器：有对象上膛时的点击不该被"聚焦继续游戏"抢走。 */
  armedCountRef?: React.RefObject<number>;
  /** 游戏状态信号：翻转时清掉上膛（暂停那一刻的悬停不该被继承）。 */
  resetKey?: unknown;
}) {
  const groups = useMemo(
    () => [...buildVoxelGeometries(structure, index * 8).entries()],
    [structure, index],
  );

  return (
    <group>
      {groups.map(([char, data], gi) => (
        <VoxelGroup
          key={char}
          data={data}
          colorName={structure.legend[char]!}
          name={structure.names?.[char]}
          structureName={structure.name}
          fallbackIndex={index * 8 + gi}
          interactive={interactive}
          armedCountRef={armedCountRef}
          resetKey={resetKey}
        />
      ))}
    </group>
  );
}

// === 取景（相机自适应）════════════════════════════════════════════════

/** objects 条目的近似半径：取景估算用，够用即可不求精确。 */
function objectExtent(obj: Scene3dObjectT): number {
  const p = obj.params ?? {};
  switch (obj.geometry) {
    case "box":
      return Math.max(p.width ?? 1.2, p.height ?? 1.2, p.depth ?? 1.2) / 2;
    case "sphere":
      return p.radius ?? 0.8;
    case "cylinder":
      return Math.max(p.radiusTop ?? 0.5, p.radiusBottom ?? 0.5, (p.height ?? 1.5) / 2);
    case "cone":
      return Math.max(p.radius ?? 0.6, (p.height ?? 1.4) / 2);
    case "torus":
    case "knot":
      return (p.radius ?? 1) + (p.tube ?? 0.35);
    case "plane":
      return Math.max(p.width ?? 3, p.height ?? 3) / 2;
  }
}

const FRAME_DIRECTION: [number, number, number] = [0.55, 0.5, 0.75];

/**
 * 未写 camera 时的自动取景：内容包围盒 → 沿固定方位角退到刚好装下的距离。
 * 大体素结构 + 固定默认机位必然装不下，所以机位必须由内容决定；
 * payload 写了 camera 就完全尊重（覆盖语义，不是叠加）。
 */
function autoFitFrame(
  block: Scene3dBlockT,
): { position: [number, number, number]; target: [number, number, number] } {
  const pts: [number, number, number][] = [];
  for (const obj of block.objects) {
    const p = obj.position ?? [0, 0, 0];
    const r = objectExtent(obj) * (obj.scale ?? 1);
    pts.push(
      [p[0]! + r, p[1]! + r, p[2]! + r],
      [p[0]! - r, p[1]! - r, p[2]! - r],
    );
  }
  for (const vs of block.voxelStructures ?? []) {
    const half = (vs.cellSize ?? 0.5) / 2;
    for (const c of expandVoxelStructure(vs)) {
      pts.push(
        [c.position[0] + half, c.position[1] + half, c.position[2] + half],
        [c.position[0] - half, c.position[1] - half, c.position[2] - half],
      );
    }
  }
  if (pts.length === 0) return { position: [0, 3, 8], target: [0, 0, 0] };

  const min = [0, 1, 2].map((k) => Math.min(...pts.map((p) => p[k]!)));
  const max = [0, 1, 2].map((k) => Math.max(...pts.map((p) => p[k]!)));
  const target = min.map((m, k) => (m + max[k]!) / 2) as [number, number, number];
  const radius = Math.max(
    ...pts.map((p) => Math.hypot(p[0] - target[0], p[1] - target[1], p[2] - target[2])),
  );
  // fov 50°（half 25°）的几何视距，再留 5% 余量
  const distance = (radius / Math.sin((50 / 2) * (Math.PI / 180))) * 1.05;
  const len = Math.hypot(...FRAME_DIRECTION);
  const position: [number, number, number] = [
    target[0] + (FRAME_DIRECTION[0] / len) * distance,
    target[1] + (FRAME_DIRECTION[1] / len) * distance,
    target[2] + (FRAME_DIRECTION[2] / len) * distance,
  ];
  return { position, target };
}

// === 可玩场景（G1 游戏块，docs/游戏块能力方案.md §2）══════════════════

/** 键位 → 输入向量：wasd 与 arrows 两套都收（schema 的 move 只是声明意图）。 */
const KEY_AXIS: Record<string, [number, number]> = {
  KeyW: [0, -1],
  ArrowUp: [0, -1],
  KeyS: [0, 1],
  ArrowDown: [0, 1],
  KeyA: [-1, 0],
  ArrowLeft: [-1, 0],
  KeyD: [1, 0],
  ArrowRight: [1, 0],
};

/** useFrame 里复用的临时向量：每帧 new Vector3 会给 GC 添堵。 */
const CAM_TARGET = new Vector3();

/**
 * 玩家节点：每帧从按键集合读输入 → 无头引擎推进 → 写回 mesh 位置，
 * 相机指数平滑跟随（脚本机位，游戏模式下 OrbitControls 不挂载）。
 * 游戏逻辑本体在 ./engine（纯函数、确定性），这里只做渲染接线。
 */
function PlayerNode({
  player,
  controls,
  obstacles,
  occluders,
  rig,
  activeRef,
  keysRef,
  game,
  spawnOverride,
  doors,
  onDoorHit,
  onDoorNear,
  resetNonce,
  roomCenter,
}: {
  player: Scene3dPlayerT;
  controls: Scene3dControlsT;
  obstacles: ReturnType<typeof collectObstacles>;
  /** 会挡视线的实体（墙/高柜）：每帧算"相机该退多远"用。 */
  occluders: CameraOccluder[];
  rig: CameraRig;
  activeRef: React.RefObject<boolean>;
  keysRef: React.RefObject<Set<string>>;
  /** 配了 rules 时的游戏状态：玩家位置从状态机来（收集/胜负在引擎里推进）。 */
  game?: {
    stateRef: React.RefObject<GameState | null>;
    onUpdate: (s: GameState) => void;
  };
  /** 出生点覆盖：从别的房间经门传送进来时，落在回程门旁（世界块方案 §三）。 */
  spawnOverride?: Vec2;
  /** 房间的门：踩进触发圈回调 onDoorHit；靠近时回调 onDoorNear（hint 条）。 */
  doors?: Scene3dDoorT[];
  onDoorHit?: (door: Scene3dDoorT) => void;
  onDoorNear?: (near: { door: Scene3dDoorT; dist: number } | null) => void;
  /** 变化即复位到出生点（R 键 / 重开）：模型摆出无解地形时的兜底出口。 */
  resetNonce?: number;
  /** 房间中心（XZ）：出生点找空地时的视线锚点，防"推到墙外"。 */
  roomCenter?: [number, number];
}) {
  const group = useRef<Group>(null);
  const spawn = player.position ?? [0, 0, 0];
  const startPos = spawnOverride ?? { x: spawn[0]!, z: spawn[2]! };
  // 出生点若落在家具里（模型常把它写在沙发上），就近找一块**同一间屋内**的
  // 空地。不能直接用 unstick：沙发贴墙时最近的面朝墙，人会被推出房间。
  const freeStart = () =>
    findFreeSpot({ ...startPos }, playerRadius(player), obstacles, {
      anchor: roomCenter ? { x: roomCenter[0], z: roomCenter[1] } : undefined,
      bounds: controls.bounds,
    });
  const posRef = useRef<Vec2>(freeStart());
  const resetNonceRef = useRef(resetNonce);
  useEffect(() => {
    if (resetNonce === undefined || resetNonceRef.current === resetNonce) return;
    resetNonceRef.current = resetNonce;
    posRef.current = freeStart();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetNonce, startPos, player, obstacles]);
  /** 首帧机位还没归位：必须无条件 snap 一次，不能等用户聚焦。 */
  const framedRef = useRef(false);

  useFrame((state, delta) => {
    // 暂停（失焦/离屏/隐藏页）只冻结**玩家推进**，相机取景照常——
    // 否则首次进入时相机停在 R3F 的默认朝向（看向原点），看不到角色，
    // 观感就是"生成了但画面一片空白"。
    if (activeRef.current) {
      // 按键集合 → 输入向量（两套键位同按取和，stepPlayer 内部会归一化）
      let ix = 0;
      let iz = 0;
      for (const code of keysRef.current ?? []) {
        const axis = KEY_AXIS[code];
        if (axis) {
          ix += axis[0]!;
          iz += axis[1]!;
        }
      }
      const g = game?.stateRef.current;
      if (g) {
        // 规则模式：状态机接管（收集/计分/胜负都在引擎里），玩家位置随状态
        const next = stepGame(g, { x: ix, z: iz }, delta, controls.speed);
        if (next !== g) {
          game!.stateRef.current = next;
          game!.onUpdate(next);
        }
        posRef.current = next.pos;
      } else {
        const next = stepPlayer(posRef.current, { x: ix, z: iz }, delta, controls.speed, obstacles, controls.bounds);
        posRef.current = next;
      }
      const p = posRef.current;
      const grp = group.current;
      if (grp) {
        grp.position.x = p.x;
        grp.position.z = p.z;
      }
      // 门判定：命中即回调（传送/提示由 GameScene 决定）；靠近则更新 hint。
      // 每帧跑但回调方自己做 diff / 冷却，这里不做节流（保持本层无状态）。
      if (onDoorHit && doors?.length) {
        const hit = findDoorAt(posRef.current, doors);
        if (hit) onDoorHit(hit);
      }
    }
    if (onDoorNear) {
      onDoorNear(doors?.length ? nearestDoor(posRef.current, doors) : null);
    }
    const pos = posRef.current;
    // 后撤距离每帧按"身后的墙"重算：玩家贴墙时视线会被墙顶截断（线上截图：
    // 整屏一面墙），拉近相机把视线抬陡即可，见 followCameraDistance 的推导。
    const dz = followCameraDistance(pos, rig, occluders);
    // 机位：首帧 snap，之后指数平滑跟随（与帧率解耦：exp(-k·dt)）
    if (!framedRef.current) {
      state.camera.position.set(pos.x, rig.height, pos.z + dz);
      framedRef.current = true;
    } else {
      const t = 1 - Math.exp(-8 * delta);
      state.camera.position.lerp(CAM_TARGET.set(pos.x, rig.height, pos.z + dz), t);
    }
    state.camera.lookAt(pos.x, 0.6, pos.z);
  });

  // y 视觉高度：让角色贴在地面上（引擎只管 XZ）
  const p = player.params ?? {};
  const y =
    player.geometry === "sphere"
      ? (p.radius ?? 0.45)
      : player.geometry === "box"
        ? (p.height ?? 0.8) / 2
        : (p.height ?? 0.9) / 2;
  const color = resolveScene3dColor(player.color, 0);
  const r = playerRadius(player);

  return (
    <group ref={group} position={[spawn[0]!, y, spawn[2]!]}>
      <mesh>
        {player.geometry === "sphere" ? (
          <sphereGeometry args={[p.radius ?? 0.45, 24, 12]} />
        ) : player.geometry === "box" ? (
          <boxGeometry args={[p.width ?? 0.8, p.height ?? 0.8, p.depth ?? 0.8]} />
        ) : (
          <cylinderGeometry args={[p.radius ?? 0.45, p.radius ?? 0.45, p.height ?? 0.9, 24]} />
        )}
        <meshStandardMaterial color={color} />
      </mesh>
      {/* 出生点标记圈：让"从哪开始"可见（半径与碰撞半径一致，只做视觉） */}
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -y + 0.02, 0]}>
        <ringGeometry args={[r + 0.15, r + 0.3, 32]} />
        <meshBasicMaterial color={color} transparent opacity={0.35} />
      </mesh>
    </group>
  );
}

// === 世界房间（世界块方案 §四/§五，批 1）══════════════════════════════

/**
 * 房间视口的运行时控制块：会话环境、房间地址、门与内容中心。
 * room 缺省 = 分享页 / 预览（INERT surface）：门只渲染成装饰，不接会话。
 */
interface RoomCtl {
  surface: WorldSurface;
  worldId: string;
  roomId: string;
  doors: Scene3dDoorT[];
  center: [number, number];
}

/** 门的视觉状态：open 可传送 / locked 缺钥匙 / ghost 目标未生成 / doc 未开放 / deco 装饰。 */
type DoorVisual = "open" | "locked" | "ghost" | "doc" | "deco";

function doorVisual(door: Scene3dDoorT, surface: WorldSurface, worldId: string): DoorVisual {
  if (door.to.doc) return "doc";
  if (!hasRoom(surface, worldId, door.to.room!)) return "ghost";
  if (door.requires && bagCount(surface, worldId, door.requires) <= 0) return "locked";
  return "open";
}

/** 门的调色：走主题 token（resolveScene3dColor），明暗两套自动成立。 */
const DOOR_COLOR: Record<DoorVisual, string> = {
  open: "brand",
  locked: "neutral-600",
  ghost: "neutral-500",
  doc: "neutral-600",
  deco: "neutral-500",
};

const DOOR_OPACITY: Record<DoorVisual, number> = {
  open: 0.55,
  locked: 0.35,
  ghost: 0.22,
  doc: 0.3,
  deco: 0.35,
};

/**
 * 门的可视体：两柱一梁的门框 + 半透明光幕 + 贴地触发圈（半径与
 * DOOR_TRIGGER_RADIUS 一致，只做视觉）。门面朝房间内容中心。
 */
function DoorNode({
  door,
  visual,
  center,
}: {
  door: Scene3dDoorT;
  visual: DoorVisual;
  center: [number, number];
}) {
  const color = resolveScene3dColor(DOOR_COLOR[visual], 0);
  const facing = Math.atan2(center[0] - door.at[0], center[1] - door.at[1]);
  return (
    <group position={[door.at[0], 0, door.at[1]]} rotation={[0, facing, 0]}>
      <mesh position={[-0.62, 1.1, 0]}>
        <boxGeometry args={[0.18, 2.2, 0.28]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0.62, 1.1, 0]}>
        <boxGeometry args={[0.18, 2.2, 0.28]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 2.28, 0]}>
        <boxGeometry args={[1.42, 0.16, 0.28]} />
        <meshStandardMaterial color={color} />
      </mesh>
      <mesh position={[0, 1.05, 0]}>
        <planeGeometry args={[1.1, 2.1]} />
        <meshBasicMaterial
          color={color}
          transparent
          opacity={DOOR_OPACITY[visual]}
          side={DoubleSide}
        />
      </mesh>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, 0.02, 0]}>
        <ringGeometry args={[0.85, 1.0, 32]} />
        <meshBasicMaterial color={color} transparent opacity={0.3} />
      </mesh>
    </group>
  );
}

/** 世界状态订阅：换房 / 背包 / 注册表变化都会通知（world-session 的 notify）。 */
function useWorldState(surface: WorldSurface, worldId: string): WorldState | null {
  const subscribe = useCallback(
    (cb: () => void) => subscribeWorld(surface, worldId, cb),
    [surface, worldId],
  );
  const getSnapshot = useCallback(() => getWorld(surface, worldId), [surface, worldId]);
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 订阅"当前生效的房间定义是不是我这份"。
 *
 * 关键点：`useWorldState` 的 snapshot 是世界状态对象，注册表变化时它的引用
 * 不变 → 不会重渲染。这里单独订阅一个 boolean，同名新块接管后旧块才会
 * 及时变成"已被取代"。
 */
function useCurrentRoomOwner(
  surface: WorldSurface,
  worldId: string,
  roomId: string,
  owner: string,
): boolean {
  const subscribe = useCallback(
    (cb: () => void) => subscribeWorld(surface, worldId, cb),
    [surface, worldId],
  );
  const getSnapshot = useCallback(
    () => isCurrentRoomOwner(surface, worldId, roomId, owner),
    [surface, worldId, roomId, owner],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 订阅"注册表变了"：只要本世界的房间注册/卸载/被接管就重渲染。
 *
 * 世界状态对象的引用在世界状态变化时才换（travel / bag），注册表变化不换
 * ——所以卡片上的门状态必须靠这个版本号刷新，否则永远停在首帧：AI 生成了
 * 厨房，客厅卡片仍然写"还没生成"（线上问题），点也点不动。
 */
function useRegistryVersion(surface: WorldSurface, worldId: string): number {
  const subscribe = useCallback(
    (cb: () => void) => subscribeWorld(surface, worldId, cb),
    [surface, worldId],
  );
  const getSnapshot = useCallback(
    () => getRegistryVersion(surface, worldId),
    [surface, worldId],
  );
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * 一个"世界房间块"的完整宿主：把本块注册进会话层，然后按会话的 position
 * 决定渲染 3D 视口（我是玩家所在房间）还是房间卡片（我在别处，这是一扇
 * 能点进去的门）。同名的多块**后注册者接管**，旧块保留为历史提示。
 */
function LiveRoom({ block, surface }: { block: Scene3dBlockT; surface: WorldSurface }) {
  const roomId = block.room!.id;
  const worldId = block.world?.id ?? `_solo.${roomId}`;
  const def = useMemo(() => buildRoomDef(block), [block]);

  // 本块的挂载者标识：注册幂等的依据（见 world-session 的 registerRoom 注释）。
  // StrictMode 会双调用渲染函数，但同一个 fiber 的 ref 在两次之间是同一个值。
  const ownerRef = useRef<string | null>(null);
  if (ownerRef.current === null) {
    ownerRef.current = `r_${Math.random().toString(36).slice(2, 10)}`;
  }
  const owner = ownerRef.current;

  // 注册必须在 **effect 里**，不能放渲染期。
  //
  // 渲染期注册 + effect 卸载会造成真故障（线上复现）：发新消息后，上面那块
  // 房间因消息列表重渲染而重挂——新 fiber 先渲染（注册，撞上还没卸载的旧
  // owner → 判冲突、注册失败），然后旧 fiber 的 cleanup 才把它删掉。于是
  // 注册表里**谁都没有**：本块显示"重复的房间 id"，别的房间的门全退回
  // "还没生成"。注册/卸载同处 effect 后，同一次 commit 里 cleanup 先于
  // setup（React 保证），顺序天然正确。
  //
  // 建会话（幂等）：首个房间定 position；有存档则恢复（position 保持）
  const [worldInit] = useState(() => ensureWorld(surface, worldId, roomId));
  useEffect(() => {
    registerRoom(surface, worldId, { ...def, owner });
    return () => unregisterRoom(surface, worldId, roomId, owner);
  }, [surface, worldId, roomId, owner, def]);
  // 同名新块接管后，旧块这里变 false → 显示"已被更新的同名块取代"
  const clash = !useCurrentRoomOwner(surface, worldId, roomId, owner);
  // 注册表变了（别的房间生成 / 卸载 / 被接管）→ 重算卡片上每扇门的状态。
  // 世界状态对象引用不变，只有这个版本号能触发重渲染（线上"AI 生成了厨房，
  // 客厅的门还写还没生成"就是它）。
  useRegistryVersion(surface, worldId);

  const world = useWorldState(surface, worldId) ?? worldInit;
  const isHere = (world.position ?? roomId) === roomId && !clash;

  // 缺 controls 的房间（schema 已拦新消息，这里兜老消息）：直接进 GameScene 会
  // 在 deriveCameraRig(undefined.camera) 处崩。降级成一句可读的说明，不白屏。
  if (!block.controls) {
    return (
      <div className="rounded-lg border border-dashed border-foreground/15 bg-foreground/[0.02] p-4 text-xs text-muted-foreground">
        房间「{block.room?.title ?? roomId}」缺少 controls（可走动的输入配置），无法进入。
        让它重新生成时给上 controls 与 player。
      </div>
    );
  }

  // 从别的房间经门传送进来时，把本块滚进视野中央：视口在消息流里可能
  // 在屏幕外，不滚的话用户看到的是"原块变成卡片"，会以为画面丢了。
  // 首次挂载不滚（wasHere 初值 = isHere），只有 false→true 那一次滚。
  const rootRef = useRef<HTMLDivElement>(null);
  const wasHereRef = useRef(isHere);
  useEffect(() => {
    if (isHere && !wasHereRef.current) {
      rootRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
    }
    wasHereRef.current = isHere;
  }, [isHere]);

  return (
    <div ref={rootRef} className="scroll-mt-6">
      {isHere ? (
        <GameScene
          block={block}
          room={{
            surface,
            worldId,
            roomId,
            doors: def.doors,
            center: def.center,
          }}
        />
      ) : (
        <RoomCard
          block={block}
          surface={surface}
          worldId={worldId}
          position={world.position}
          clash={clash}
        />
      )}
    </div>
  );
}

/** 房间卡片：非当前房间的块显示成"一扇能点进去的门"。 */
function RoomCard({
  block,
  surface,
  worldId,
  position,
  clash,
}: {
  block: Scene3dBlockT;
  surface: WorldSurface;
  worldId: string;
  position: string | null;
  clash: boolean;
}) {
  const roomId = block.room!.id;
  // 冲突块（同名的后到者）不是"玩家的位置"：不加这个判断，两块同名时卡片
  // 会同时显示"你在这里"，玩家分不清自己在哪
  const isHere = !clash && position === roomId;
  return (
    <div className="rounded-lg border border-dashed border-foreground/15 bg-foreground/[0.02] p-4">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium">
            {block.room?.title ?? roomId}
          </div>
          <div className="mt-0.5 text-xs text-muted-foreground">
            {block.world?.title ? `${block.world.title} · ` : ""}房间 {roomId}
            {clash ? ` · 已有更新的同名房间块（往下翻），这块仅作历史` : ""}
          </div>
        </div>
        {clash ? (
          <span className="shrink-0 rounded-full border border-dashed px-2.5 py-1 text-[11px] text-muted-foreground">
            已被取代
          </span>
        ) : isHere ? (
          <span className="shrink-0 rounded-full border border-brand/30 bg-brand/10 px-2.5 py-1 text-[11px] text-brand">
            你在这里
          </span>
        ) : (
          <button
            type="button"
            onClick={() => travel(surface, worldId, roomId)}
            className="shrink-0 rounded-md border bg-background px-3 py-1.5 text-xs transition-colors hover:bg-muted"
          >
            {position ? `前往（当前在 ${position}）` : "进入这个房间"}
          </button>
        )}
      </div>
      {(block.doors?.length ?? 0) > 0 ? (
        <div className="mt-3 space-y-1.5">
          {block.doors!.map((door, i) => {
            const visual = doorVisual(door, surface, worldId);
            return (
              <div
                key={i}
                className="flex items-center justify-between gap-2 rounded-md border border-foreground/[0.06] bg-foreground/[0.02] px-2.5 py-1.5 text-xs"
              >
                <span className="truncate text-muted-foreground">
                  {door.label ?? "门"} → {door.to.room ?? door.to.doc}
                </span>
                <span
                  className={
                    visual === "open"
                      ? "shrink-0 text-brand"
                      : "shrink-0 text-muted-foreground"
                  }
                >
                  {visual === "open"
                    ? "可通行"
                    : visual === "ghost"
                      ? "还没生成"
                      : visual === "locked"
                        ? `需要 ${door.requires}`
                        : visual === "doc"
                          ? "文档门（暂未开放）"
                          : "装饰"}
                </span>
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

/**
 * 可玩场景容器：**容器焦点 = 唯一的"游戏进行中"开关**（焦点规矩，方案
 * §2.6——canvas 获得焦点才捕获按键，失焦即暂停，绝不全局劫持键盘）。
 * 离视口（IntersectionObserver）与标签页隐藏同样强制暂停。
 */
function GameScene({ block, room }: { block: Scene3dBlockT; room?: RoomCtl }) {
  const controls = block.controls!;
  const player = block.player ?? defaultPlayer();
  const rules = block.rules;
  const ctx = useBlockContext();

  // 从别的房间经门传送进来时的出生点（落在回程门旁）：读后即清，只在本
  // 视口首次挂载时生效；没有则用 payload 的 player.position。
  const [entry] = useState<[number, number] | undefined>(() =>
    room ? takePendingEntry(room.surface, room.worldId, room.roomId) : undefined,
  );

  // === 门与世界（room 存在时启用；缺省 = 分享页把门渲染成装饰）===
  const roomRef = useRef<RoomCtl | undefined>(room);
  roomRef.current = room;
  const [doorHint, setDoorHint] = useState<{
    door: Scene3dDoorT;
    visual: DoorVisual;
  } | null>(null);
  const doorCooldownRef = useRef<{ key: string; at: number } | null>(null);

  // 靠近提示：每帧回调在这里做 diff（门引用或状态变了才 setState）
  const onDoorNear = useCallback((near: { door: Scene3dDoorT; dist: number } | null) => {
    const ctl = roomRef.current;
    setDoorHint((prev) => {
      const next = !near
        ? null
        : !ctl
          ? { door: near.door, visual: "deco" as DoorVisual }
          : { door: near.door, visual: doorVisual(near.door, ctl.surface, ctl.worldId) };
      if (prev?.door === next?.door && prev?.visual === next?.visual) return prev;
      return next;
    });
  }, []);

  // 过一次门：状态分派全在这里（走门命中与提示条上的"穿过去"按钮共用）。
  const travelThrough = useCallback((door: Scene3dDoorT) => {
    const ctl = roomRef.current;
    if (!ctl) return;
    if (door.to.doc) {
      // 文档门（批 3 启用）：先占住协议位，运行时明确说"暂未开放"
      logEvent("game.travel", { via: "doc", result: "unavailable" });
      setDoorHint({ door, visual: "doc" });
      return;
    }
    const targetId = door.to.room!;
    if (!hasRoom(ctl.surface, ctl.worldId, targetId)) {
      logEvent("game.travel", { via: "door", result: "missing", to: targetId });
      setDoorHint({ door, visual: "ghost" });
      return;
    }
    if (door.requires && bagCount(ctl.surface, ctl.worldId, door.requires) <= 0) {
      logEvent("game.travel", { via: "door", result: "denied", item: door.requires });
      setDoorHint({ door, visual: "locked" });
      return;
    }
    if (door.requires && door.consumable) {
      addBag(ctl.surface, ctl.worldId, door.requires, -1);
    }
    const target = getRoom(ctl.surface, ctl.worldId, targetId);
    const spawn = door.spawnAt ?? (target ? entrySpawn(target, ctl.roomId) : undefined);
    if (spawn) setPendingEntry(ctl.surface, ctl.worldId, targetId, spawn);
    travel(ctl.surface, ctl.worldId, targetId);
    logEvent("game.travel", { via: "door", from: ctl.roomId, to: targetId });
    // travel 会把本块的视口卸下（position 变了，本块变卡片）——不用做收尾
  }, []);

  // 走门命中：同一扇门 1.5s 冷却——require 失败时玩家还站在触发圈里，
  // 没有冷却会每帧重复提示。
  const onDoorHit = useCallback(
    (door: Scene3dDoorT) => {
      const now = performance.now();
      const key = `${door.at[0]}|${door.at[1]}|${door.to.room ?? door.to.doc}`;
      const last = doorCooldownRef.current;
      if (last && last.key === key && now - last.at < 1500) return;
      doorCooldownRef.current = { key, at: now };
      travelThrough(door);
    },
    [travelThrough],
  );

  // 格子地图展开成实体（G2 批 a）：地图以原点为中心铺开，玩家出生点写原点
  // 附近即天然在场内。世界对象 = 显式 objects + 地图实体，机位/障碍都按世界算。
  const worldObjects = useMemo(() => {
    const mapObjs = block.map ? parseGameMap(block.map) : [];
    return mapObjs.length ? [...block.objects, ...mapObjs] : block.objects;
  }, [block.objects, block.map]);
  const obstacles = useMemo(
    () => [
      ...collectObstacles(worldObjects),
      // 地图外圈隐形墙：模型忘画边界墙时玩家也出不了场（G1 欠账的贴边滑动
      // 由这层矩形障碍白拿现成的轴分离滑动逻辑）。
      ...(block.map ? rectWalls(gameMapBounds(block.map)) : []),
    ],
    [worldObjects, block.map],
  );
  // 取景遮挡体（solid 且高过玩家）：机位每帧按它算后撤距离，避免贴墙时被墙顶挡住。
  const occluders = useMemo(() => collectCameraOccluders(worldObjects), [worldObjects]);
  const gameEntities = useMemo(() => collectGameEntities(worldObjects), [worldObjects]);
  const gameEnabled = Boolean(rules) && gameEntities.length > 0;

  const containerRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [offscreen, setOffscreen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [started, setStarted] = useState(false);
  // 递增即"复位"：玩家按 R（或规则模式重开）时让 PlayerNode 把人放回出生点
  const [resetNonce, setResetNonce] = useState(0);
  const keysRef = useRef<Set<string>>(new Set());
  const activeRef = useRef(false);

  const active = focused && !offscreen && !hidden;

  // activeRef 同步给 Canvas 内部的 useFrame（ref 穿 R3F 边界比 state 稳）。
  useEffect(() => {
    activeRef.current = active;
  }, [active]);

  // 会话事件（方案 §四）：started/resumed/paused 随真实状态迁移打，
  // 不节流也不去重——它们本来就只由用户的焦点动作驱动。
  const prevActiveRef = useRef(false);
  const startedRef = useRef(false);
  useEffect(() => {
    if (active && !prevActiveRef.current) {
      logEvent("game.session", { result: startedRef.current ? "resumed" : "started" });
      startedRef.current = true;
      setStarted(true);
    } else if (!active && prevActiveRef.current) {
      logEvent("game.session", { result: "paused" });
    }
    prevActiveRef.current = active;
  }, [active]);

  // 离视口自动暂停：RAF 会节流，但输入与移动循环要显式停（§2.6）。
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const io = new IntersectionObserver(([entry]) => setOffscreen(!entry.isIntersecting), {
      threshold: 0.15,
    });
    io.observe(el);
    return () => io.disconnect();
  }, []);

  useEffect(() => {
    const onVis = () => setHidden(document.hidden);
    document.addEventListener("visibilitychange", onVis);
    return () => document.removeEventListener("visibilitychange", onVis);
  }, []);

  // 按键只挂容器（聚焦时才收得到），方向键 preventDefault 防页面滚动；
  // 失焦清空按键集合——否则按着 W 切走，回来会"幽灵前进"。
  // Esc 主动暂停（交还焦点给页面）。
  function handleKey(e: ReactKeyboardEvent<HTMLDivElement>) {
    if (e.code === "Escape") {
      containerRef.current?.blur();
      return;
    }
    // R = 复位。兜底中的兜底：模型把家具摆得没有一条通路时（缝比人还窄、
    // 门被堵死），玩家不至于只能刷新页面。规则模式顺带把这一局重开。
    if (e.code === "KeyR" && e.type === "keydown") {
      e.preventDefault();
      setResetNonce((n) => n + 1);
      if (gameEnabled) resetGame();
      return;
    }
    if (!KEY_AXIS[e.code]) return;
    e.preventDefault();
    if (e.type === "keydown") keysRef.current.add(e.code);
    else keysRef.current.delete(e.code);
  }

  const spawn = player.position ?? [0, 0, 0];
  // 出生点：传送 entry 优先（回程门旁），否则 payload 出生点
  const spawnXZ: Vec2 = entry
    ? { x: entry[0], z: entry[1] }
    : { x: spawn[0]!, z: spawn[2]! };
  // 机位由场景尺度派生（写死常量会让大房间的相机退到墙外，见 engine.ts 的说明）
  const rig = useMemo(() => deriveCameraRig(worldObjects, controls.camera), [worldObjects, controls.camera]);
  // 初始机位也用同一套后撤距离：否则首帧会先贴一次墙、再被下面的 snap 纠正（闪一下）
  const startDz = followCameraDistance(spawnXZ, rig, occluders);

  // 游戏状态机（G2 批 b）：配置在首次渲染定格（确定性由引擎保证，重玩走 reset）
  const gameRef = useRef<GameState | null>(null);
  if (gameEnabled && gameRef.current === null) {
    gameRef.current = createGameState(
      spawnXZ,
      gameEntities,
      rules!,
      {
        obstacles,
        bounds: controls.bounds,
        anchor: room?.center ? { x: room.center[0], z: room.center[1] } : undefined,
      },
    );
  }
  const aliveKeyOf = (s: GameState | null) =>
    s ? s.remaining.map((e) => e.id).join(",") : gameEntities.map((e) => e.id).join(",");
  const [hud, setHud] = useState(() => ({
    score: 0,
    status: "playing" as GameStatus,
    aliveKey: aliveKeyOf(gameRef.current),
    secs: gameRef.current?.timeLeft === null || gameRef.current === null ? -1 : Math.ceil(gameRef.current.timeLeft),
  }));
  // PlayerNode 每帧回调：只在 HUD 关心的量变化时 setState（每帧 setState 会卡）。
  const onGameUpdate = useCallback((s: GameState) => {
    setHud((prev) => {
      const aliveKey = s.remaining.map((e) => e.id).join(",");
      const secs = s.timeLeft === null ? -1 : Math.ceil(s.timeLeft);
      if (prev.score === s.score && prev.status === s.status && prev.aliveKey === aliveKey && prev.secs === secs) {
        return prev;
      }
      return { score: s.score, status: s.status, aliveKey, secs };
    });
  }, []);

  // 胜负事件（方案 §四）：won / lost 各打一次；abandoned 在玩到一半卸载时打。
  useEffect(() => {
    if (hud.status !== "playing") logEvent("game.session", { result: hud.status });
  }, [hud.status]);
  useEffect(
    () => () => {
      if (gameRef.current?.status === "playing" && startedRef.current) {
        logEvent("game.session", { result: "abandoned" });
      }
    },
    [],
  );

  // 重玩：状态机整体重建（schema 已保证配置自洽，重置不产生半开局面）；
  // 出生点同样尊重传送 entry——"再玩一次"是重玩这一局，不是回出生点
  function resetGame() {
    if (!rules) return;
    gameRef.current = createGameState(
      spawnXZ,
      gameEntities,
      rules,
      { obstacles, bounds: controls.bounds },
    );
    setHud({
      score: 0,
      status: "playing",
      aliveKey: aliveKeyOf(gameRef.current),
      secs: gameRef.current.timeLeft === null ? -1 : Math.ceil(gameRef.current.timeLeft),
    });
  }

  // 房间终局的会话侧收尾：记分（乐观，只升不降）+ 胜利奖励入背包
  // （rules.reward）——这是条件门（doors[].requires）的道具来源。
  const rewardRef = useRef(false);
  useEffect(() => {
    const ctl = roomRef.current;
    if (!ctl) return;
    if (hud.status === "won" && !rewardRef.current) {
      rewardRef.current = true;
      setRoomScore(ctl.surface, ctl.worldId, ctl.roomId, hud.score);
      if (rules?.reward) {
        addBag(ctl.surface, ctl.worldId, rules.reward.item, rules.reward.count ?? 1);
      }
    } else if (hud.status === "playing") {
      rewardRef.current = false;
    }
  }, [hud.status, hud.score, rules]);

  // 背包展示（渲染期直读：addBag 会 notify 触发重渲染）
  const bagEntries = room
    ? Object.entries(getWorld(room.surface, room.worldId)?.bag ?? {})
    : [];

  // 已收集的实体 id：渲染层据此隐藏消失的收集物（hazard 触发即判负，无需隐藏）
  const collectedIds = useMemo(() => {
    const alive = new Set(hud.aliveKey ? hud.aliveKey.split(",").map(Number) : []);
    return new Set(gameEntities.map((e) => e.id).filter((id) => !alive.has(id)));
  }, [hud.aliveKey, gameEntities]);

  // 追问的三态规矩：未开始时点击=开始游戏；进行中对象不响应（点击属于游戏）；
  // 暂停后（玩过一把）才放行追问——再配合悬浮门控，误触不会把人从游戏里拽走。
  const askable = started && !active;
  // 有对象已"上膛"（悬停满门控时长）时，pointerdown 不抢焦点：
  // 否则「聚焦 → 游戏恢复 → 追问资格消失」，暂停态的追问入口会永远失效。
  // 用计数而不是布尔：多个对象各自上膛/解除，互相不能覆盖。
  const armedCountRef = useRef(0);
  // 兜底：被上膛吞掉的那次点击之后，600ms 内的再次点击一律放行聚焦。
  // 只吞一次是为了防死锁——用户明明想玩，鼠标恰好停在家具上时，第一次点击
  // 给了追问机会，第二次就是明确表达"我要继续"，不该再挡。
  const swallowAtRef = useRef(0);

  return (
    <div
      ref={containerRef}
      tabIndex={0}
      onFocus={() => setFocused(true)}
      onBlur={() => {
        setFocused(false);
        keysRef.current.clear();
      }}
      onPointerDown={(e) => {
        if (armedCountRef.current > 0 && Date.now() - swallowAtRef.current > 600) {
          // 这次点击属于"上膛后的追问"：连**浏览器默认聚焦**也要挡掉。点击
          // tabindex 祖先内部的元素时浏览器会默认聚焦它，绕过下面的判断，
          // 把游戏恢复、追问资格瞬间清掉——实测就是这个让门控看起来失效。
          swallowAtRef.current = Date.now();
          e.preventDefault();
          return;
        }
        // preventScroll：聚焦不该把页面滚动到块上（那才是真的"跳到游戏外"）
        containerRef.current?.focus({ preventScroll: true });
      }}
      onKeyDown={handleKey}
      onKeyUp={handleKey}
      aria-label="可玩 3D 场景：点击画面后用 WASD 或方向键移动角色，Esc 暂停，R 回到出生点"
      // 底色跟随主题：相机贴着墙时视野会越过墙顶，纯透明会露出刺眼的页面白
      className="relative h-[360px] w-full overflow-hidden rounded-lg bg-muted/40 outline-none focus-visible:ring-1 focus-visible:ring-brand/30"
    >
      <Canvas
        camera={{ position: [spawnXZ.x, rig.height, spawnXZ.z + startDz], fov: 50 }}
        gl={{ alpha: true, antialias: true }}
        dpr={[1, 2]}
        style={{ background: "transparent" }}
      >
        <ambientLight intensity={0.8} />
        <directionalLight position={[5, 8, 5]} intensity={1.4} />
        {/*
          兜底地面（渲染器自带，不属于世界数据）：相机贴着墙时视野会越过墙顶，
          没有它用户看到的就是一片虚空，像是"没生成出来"。压在地板下方 0.02，
          有地板时被完全盖住；不参与碰撞（引擎只认 solid 对象）。
        */}
        <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -0.02, 0]}>
          <planeGeometry args={[400, 400]} />
          <meshStandardMaterial color={resolveScene3dColor("neutral-300", 0)} />
        </mesh>
        {worldObjects.map((obj, i) =>
          collectedIds.has(i) ? null : (
            <ObjectNode
              key={i}
              obj={obj}
              index={i}
              interactive={askable}
              armedCountRef={armedCountRef}
              resetKey={active}
            />
          ),
        )}
        {(block.voxelStructures ?? []).map((vs, i) => (
          <VoxelStructureNode
            key={i}
            structure={vs}
            index={i}
            interactive={askable}
            armedCountRef={armedCountRef}
            resetKey={active}
          />
        ))}
        {(room?.doors ?? block.doors ?? []).map((door, i) => (
          <DoorNode
            key={i}
            door={door}
            visual={room ? doorVisual(door, room.surface, room.worldId) : "deco"}
            center={room?.center ?? [0, 0]}
          />
        ))}
        <PlayerNode
          player={player}
          controls={controls}
          obstacles={obstacles}
          occluders={occluders}
          rig={rig}
          activeRef={activeRef}
          keysRef={keysRef}
          game={gameEnabled ? { stateRef: gameRef, onUpdate: onGameUpdate } : undefined}
          spawnOverride={spawnXZ}
          doors={room?.doors ?? block.doors}
          onDoorHit={room ? onDoorHit : undefined}
          onDoorNear={room || block.doors?.length ? onDoorNear : undefined}
          resetNonce={resetNonce}
          roomCenter={room?.center}
        />
        {/* 不挂 OrbitControls：相机由引擎脚本控制（§2.1） */}
      </Canvas>
      {/* 焦点规矩的 UI 面：**必须是真的按钮**（线上踩过坑，见下）。
          pointer-events-none 的提示条 + "点击画面聚焦"在追问门控上膛时会死锁：
          暂停态鼠标静止停在家具上 → 对象上膛（armedCount>0）→ 容器的 pointerdown
          走"这次点击属于追问"分支、preventDefault、不聚焦 → 用户按提示反复点画面
          都没反应，只能以为"游戏坏了"。按钮是永远可用的恢复入口：pointerdown
          直接聚焦容器（并挡掉浏览器给按钮的默认聚焦）。 */}
      {!active ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <button
            type="button"
            onPointerDown={(e) => {
              e.stopPropagation();
              e.preventDefault();
              containerRef.current?.focus({ preventScroll: true });
            }}
            className="pointer-events-auto rounded-full border bg-background/90 px-3 py-1 text-[11px] text-muted-foreground shadow-sm transition-colors hover:bg-muted hover:text-foreground"
          >
            {started ? "已暂停 · 点这里继续（Esc 也可暂停）" : "点这里开始 · WASD / 方向键移动"}
          </button>
        </div>
      ) : null}
      {/* 门提示：ghost 给"让 AI 生成"入口；open 给"穿过去"按钮——门洞被模型
          的墙堵住时，玩家走不到触发圈里（差半米就是过不去），按钮是兜底出口。 */}
      {doorHint ? (
        <div className="absolute inset-x-0 top-12 flex justify-center">
          <div className="flex items-center gap-2 rounded-full border bg-background/90 px-3 py-1.5 text-[11px] shadow-sm">
            <span className="text-muted-foreground">
              {doorHint.visual === "ghost"
                ? `${doorHint.door.label ?? "这扇门"}：目标房间还没生成`
                : doorHint.visual === "locked"
                  ? `${doorHint.door.label ?? "门"}：需要「${doorHint.door.requires}」`
                  : doorHint.visual === "doc"
                    ? `${doorHint.door.label ?? "这扇门"}：文档门暂未开放`
                    : `${doorHint.door.label ?? "门"} · 可通行`}
            </span>
            {doorHint.visual === "open" && room ? (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() => travelThrough(doorHint.door)}
                className="rounded-full border bg-background px-2 py-0.5 font-medium transition-colors hover:bg-muted"
              >
                穿过去
              </button>
            ) : null}
            {doorHint.visual === "ghost" && ctx.canAsk && room ? (
              <button
                type="button"
                onPointerDown={(e) => e.stopPropagation()}
                onClick={() =>
                  ctx.ask(
                    `请把房间「${doorHint.door.to.room}」生成出来（世界 ${room.worldId}），并放一扇指回「${block.room?.title ?? room.roomId}」的门`,
                  )
                }
                className="rounded-full border bg-background px-2 py-0.5 font-medium transition-colors hover:bg-muted"
              >
                让 AI 生成
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
      {gameEnabled ? (
        <>
          {/* HUD（DOM overlay，不用 drei Text）：颜色走主题 token，房间/分数/背包/限时 */}
          <div className="pointer-events-none absolute inset-x-0 top-2 flex items-start justify-between gap-2 px-3 text-[11px]">
            <div className="flex flex-wrap gap-1.5">
              {room ? (
                <span className="rounded-full border bg-background/85 px-2.5 py-1 text-muted-foreground shadow-sm">
                  {block.room?.title ?? room.roomId}
                </span>
              ) : null}
              {/* 分数只在真的配了 rules 时才显示：默认可玩场景没有计分，
                  挂个"分数 0"只会让人以为漏了玩法 */}
              {rules ? (
                <span className="rounded-full border bg-background/85 px-2.5 py-1 text-muted-foreground shadow-sm">
                  分数 {hud.score}
                  {rules.win.score !== undefined ? ` / 目标 ${rules.win.score}` : ""}
                </span>
              ) : null}
              <span className="rounded-full border bg-background/85 px-2.5 py-1 text-muted-foreground/70 shadow-sm">
                R 复位
              </span>
            </div>
            <div className="flex flex-wrap justify-end gap-1.5">
              {bagEntries.length > 0 ? (
                <span className="rounded-full border bg-background/85 px-2.5 py-1 text-muted-foreground shadow-sm">
                  {bagEntries.map(([item, n]) => `${item}×${n}`).join(" · ")}
                </span>
              ) : null}
              {hud.secs >= 0 ? (
                <span className="rounded-full border bg-background/85 px-2.5 py-1 text-muted-foreground shadow-sm">
                  剩余 {hud.secs}s
                </span>
              ) : null}
            </div>
          </div>
          {hud.status !== "playing" ? (
            <div className="absolute inset-0 flex items-center justify-center bg-background/55">
              <div className="flex flex-col items-center gap-2 rounded-lg border bg-background/90 px-5 py-4 text-center shadow-sm">
                <div className="text-sm font-medium">
                  {hud.status === "won" ? "胜利！" : "失败"}
                </div>
                <div className="text-[11px] text-muted-foreground">得分 {hud.score}</div>
                <button
                  type="button"
                  onClick={resetGame}
                  className="rounded-md border bg-background px-3 py-1 text-xs transition-colors hover:bg-muted"
                >
                  再玩一次
                </button>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export default function SceneCanvas({ block }: { block: Scene3dBlockT }) {
  // surface 一次性取（无条件 hook）：世界块按它决定接会话还是退装饰
  const surface = useBlockContext().surface;
  // 世界房间块（给了 room/world/doors）走 LiveRoom：视口按会话 position 分派
  // （我是玩家所在房间 → 3D 视口；否则 → 房间卡片）。分享页 / 预览（INERT
  // surface）不建会话：世界收缩成一个房间，门是装饰——既有约定不破。
  if (block.room || block.world || block.doors?.length) {
    if (surface === "chat" || surface === "document") {
      return <LiveRoom block={block} surface={surface} />;
    }
    // 分享页 / 预览：不建会话（世界收缩成一间房）。没有 controls 时不能进
    // GameScene——它会取 block.controls.camera 而崩，落到下面的展示路径。
    if (block.controls) return <GameScene block={block} />;
  }
  // 可玩场景（配了 controls）走 GameScene：相机脚本化、焦点暂停等全在那边；
  // 纯展示场景保持原路径（OrbitControls 自由旋转）。schema 的 superRefine
  // 已保证出生点/活动半径自洽，这里不再重复校验。
  if (block.controls) return <GameScene block={block} />;

  const frame = useMemo(
    () =>
      block.camera
        ? {
            position: block.camera.position,
            target: block.camera.target ?? ([0, 0, 0] as [number, number, number]),
          }
        : autoFitFrame(block),
    [block],
  );

  return (
    // 透明底（alpha: true）：底色交给卡片 CSS，明暗模式自适应自动成立，
    // 也省掉"材质色跟着模式重建"的一份同步逻辑（方案 §1.3）。
    <div className="h-[360px] w-full overflow-hidden rounded-lg">
      <Canvas
        camera={{ position: frame.position, fov: 50 }}
        gl={{ alpha: true, antialias: true }}
        dpr={[1, 2]}
        style={{ background: "transparent" }}
      >
        <ambientLight intensity={0.8} />
        <directionalLight position={[5, 8, 5]} intensity={1.4} />
        {block.objects.map((obj, i) => (
          <ObjectNode key={i} obj={obj} index={i} />
        ))}
        {(block.voxelStructures ?? []).map((vs, i) => (
          <VoxelStructureNode key={i} structure={vs} index={i} />
        ))}
        <OrbitControls
          makeDefault
          target={frame.target}
          autoRotate={block.autoRotate ?? false}
          autoRotateSpeed={0.8}
          enablePan={false}
        />
      </Canvas>
    </div>
  );
}
