"use client";

import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BufferGeometry,
  DoubleSide,
  Float32BufferAttribute,
  type Group,
  type Mesh,
  PlaneGeometry,
} from "three";

import type {
  Scene3dBlockT,
  Scene3dObjectT,
  VoxelStructureT,
} from "@/lib/chat/blocks-schema";
import { buildVoxelGeometries, expandVoxelStructure, type VoxelMeshData } from "@/lib/chat/voxel";
import { resolveScene3dColor } from "@/lib/theme/scene3d";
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

function ObjectNode({ obj, index }: { obj: Scene3dObjectT; index: number }) {
  const ctx = useBlockContext();
  const group = useRef<Group>(null);
  const mesh = useRef<Mesh>(null);
  const clock = useRef(0);
  const [hovered, setHovered] = useState(false);
  const color = resolveScene3dColor(obj.color, index);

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

  const clickable = ctx.canAsk && Boolean(obj.name);

  // 悬浮反馈 = 指针 + 自发光提亮（原来是加一盏 pointLight，效果像"闪灯"不像"高亮"）。
  // 卸载时把指针还原，否则光标会一直停在 hand 上。
  useEffect(() => {
    return () => {
      if (hovered) document.body.style.cursor = "auto";
    };
  }, [hovered]);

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
              ctx.ask(
                `场景里的「${obj.name}」（${GEOMETRY_LABEL[obj.geometry]}）是什么？展开讲讲它的作用`,
              );
            }
          : undefined
      }
      onPointerOver={
        clickable
          ? () => {
              setHovered(true);
              document.body.style.cursor = "pointer";
            }
          : undefined
      }
      onPointerOut={
        clickable
          ? () => {
              setHovered(false);
              document.body.style.cursor = "auto";
            }
          : undefined
      }
    >
      <mesh ref={mesh}>
        <Geometry obj={obj} />
        <meshStandardMaterial
          color={color}
          emissive={hovered ? color : undefined}
          emissiveIntensity={hovered ? 0.35 : 0}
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
}: {
  data: VoxelMeshData;
  colorName: string;
  name?: string;
  structureName?: string;
  fallbackIndex: number;
}) {
  const ctx = useBlockContext();
  const [hovered, setHovered] = useState(false);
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

  const clickable = ctx.canAsk && Boolean(name);

  useEffect(() => {
    return () => {
      if (hovered) document.body.style.cursor = "auto";
    };
  }, [hovered]);

  return (
    <mesh
      geometry={geometry}
      onClick={
        clickable
          ? (e) => {
              e.stopPropagation();
              ctx.ask(
                `结构「${structureName ?? "体素结构"}」里的「${name}」（${data.blocks} 块）是什么？展开讲讲它的作用`,
              );
            }
          : undefined
      }
      onPointerOver={
        clickable
          ? () => {
              setHovered(true);
              document.body.style.cursor = "pointer";
            }
          : undefined
      }
      onPointerOut={
        clickable
          ? () => {
              setHovered(false);
              document.body.style.cursor = "auto";
            }
          : undefined
      }
    >
      {/* vertexColors：AO 明暗在顶点色里，材质色保持默认白（乘法基） */}
      <meshStandardMaterial
        vertexColors
        emissive={hovered ? color : undefined}
        emissiveIntensity={hovered ? 0.35 : 0}
      />
    </mesh>
  );
}

/** 一个体素结构：合并网格纯函数一次出全部分组，逐组装载。 */
function VoxelStructureNode({
  structure,
  index,
}: {
  structure: VoxelStructureT;
  index: number;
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

export default function SceneCanvas({ block }: { block: Scene3dBlockT }) {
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
