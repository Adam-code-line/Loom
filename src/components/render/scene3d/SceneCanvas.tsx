"use client";

import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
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
  Scene3dObjectT,
  Scene3dPlayerT,
  VoxelStructureT,
} from "@/lib/chat/blocks-schema";
import {
  collectGameEntities,
  collectObstacles,
  createGameState,
  defaultPlayer,
  deriveCameraRig,
  gameMapBounds,
  parseGameMap,
  playerRadius,
  rectWalls,
  stepGame,
  stepPlayer,
  type CameraRig,
  type GameStatus,
  type GameState,
  type Vec2,
} from "./engine";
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
  rig,
  activeRef,
  keysRef,
  game,
}: {
  player: Scene3dPlayerT;
  controls: Scene3dControlsT;
  obstacles: ReturnType<typeof collectObstacles>;
  rig: CameraRig;
  activeRef: React.RefObject<boolean>;
  keysRef: React.RefObject<Set<string>>;
  /** 配了 rules 时的游戏状态：玩家位置从状态机来（收集/胜负在引擎里推进）。 */
  game?: {
    stateRef: React.RefObject<GameState | null>;
    onUpdate: (s: GameState) => void;
  };
}) {
  const group = useRef<Group>(null);
  const spawn = player.position ?? [0, 0, 0];
  const posRef = useRef<Vec2>({ x: spawn[0]!, z: spawn[2]! });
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
    }
    const pos = posRef.current;
    // 机位：首帧 snap，之后指数平滑跟随（与帧率解耦：exp(-k·dt)）
    if (!framedRef.current) {
      state.camera.position.set(pos.x, rig.height, pos.z + rig.dist);
      framedRef.current = true;
    } else {
      const t = 1 - Math.exp(-8 * delta);
      state.camera.position.lerp(CAM_TARGET.set(pos.x, rig.height, pos.z + rig.dist), t);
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

/**
 * 可玩场景容器：**容器焦点 = 唯一的"游戏进行中"开关**（焦点规矩，方案
 * §2.6——canvas 获得焦点才捕获按键，失焦即暂停，绝不全局劫持键盘）。
 * 离视口（IntersectionObserver）与标签页隐藏同样强制暂停。
 */
function GameScene({ block }: { block: Scene3dBlockT }) {
  const controls = block.controls!;
  const player = block.player ?? defaultPlayer();
  const rules = block.rules;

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
  const gameEntities = useMemo(() => collectGameEntities(worldObjects), [worldObjects]);
  const gameEnabled = Boolean(rules) && gameEntities.length > 0;

  const containerRef = useRef<HTMLDivElement>(null);
  const [focused, setFocused] = useState(false);
  const [offscreen, setOffscreen] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [started, setStarted] = useState(false);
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
    if (!KEY_AXIS[e.code]) return;
    e.preventDefault();
    if (e.type === "keydown") keysRef.current.add(e.code);
    else keysRef.current.delete(e.code);
  }

  const spawn = player.position ?? [0, 0, 0];
  // 机位由场景尺度派生（写死常量会让大房间的相机退到墙外，见 engine.ts 的说明）
  const rig = useMemo(() => deriveCameraRig(worldObjects, controls.camera), [worldObjects, controls.camera]);

  // 游戏状态机（G2 批 b）：配置在首次渲染定格（确定性由引擎保证，重玩走 reset）
  const gameRef = useRef<GameState | null>(null);
  if (gameEnabled && gameRef.current === null) {
    gameRef.current = createGameState(
      { x: spawn[0]!, z: spawn[2]! },
      gameEntities,
      rules!,
      { obstacles, bounds: controls.bounds },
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

  // 重玩：状态机整体重建（schema 已保证配置自洽，重置不产生半开局面）
  function resetGame() {
    if (!rules) return;
    gameRef.current = createGameState(
      { x: spawn[0]!, z: spawn[2]! },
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
        if (armedCountRef.current > 0) {
          // 这次点击属于"上膛后的追问"：连**浏览器默认聚焦**也要挡掉。点击
          // tabindex 祖先内部的元素时浏览器会默认聚焦它，绕过下面的判断，
          // 把游戏恢复、追问资格瞬间清掉——实测就是这个让门控看起来失效。
          e.preventDefault();
          return;
        }
        // preventScroll：聚焦不该把页面滚动到块上（那才是真的"跳到游戏外"）
        containerRef.current?.focus({ preventScroll: true });
      }}
      onKeyDown={handleKey}
      onKeyUp={handleKey}
      aria-label="可玩 3D 场景：点击画面后用 WASD 或方向键移动角色，Esc 暂停"
      // 底色跟随主题：相机贴着墙时视野会越过墙顶，纯透明会露出刺眼的页面白
      className="relative h-[360px] w-full overflow-hidden rounded-lg bg-muted/40 outline-none focus-visible:ring-1 focus-visible:ring-brand/30"
    >
      <Canvas
        camera={{ position: [spawn[0]!, rig.height, spawn[2]! + rig.dist], fov: 50 }}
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
        <PlayerNode
          player={player}
          controls={controls}
          obstacles={obstacles}
          rig={rig}
          activeRef={activeRef}
          keysRef={keysRef}
          game={gameEnabled ? { stateRef: gameRef, onUpdate: onGameUpdate } : undefined}
        />
        {/* 不挂 OrbitControls：相机由引擎脚本控制（§2.1） */}
      </Canvas>
      {/* 焦点规矩的 UI 面：pointer-events-none，点击落到容器上完成聚焦 */}
      {!active ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-2 flex justify-center">
          <span className="rounded-full border bg-background/85 px-3 py-1 text-[11px] text-muted-foreground shadow-sm">
            {started ? "已暂停 · 点击画面继续（Esc 也可暂停）" : "点击画面开始 · WASD / 方向键移动"}
          </span>
        </div>
      ) : null}
      {gameEnabled ? (
        <>
          {/* HUD（DOM overlay，不用 drei Text）：颜色走主题 token，分数/目标/限时 */}
          <div className="pointer-events-none absolute inset-x-0 top-2 flex justify-between px-3 text-[11px]">
            <span className="rounded-full border bg-background/85 px-2.5 py-1 text-muted-foreground shadow-sm">
              分数 {hud.score}
              {rules?.win.score !== undefined ? ` / 目标 ${rules.win.score}` : ""}
            </span>
            {hud.secs >= 0 ? (
              <span className="rounded-full border bg-background/85 px-2.5 py-1 text-muted-foreground shadow-sm">
                剩余 {hud.secs}s
              </span>
            ) : null}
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
