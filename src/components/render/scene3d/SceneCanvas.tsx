"use client";

import { Canvas, useFrame } from "@react-three/fiber";
import { OrbitControls } from "@react-three/drei";
import { useRef, useState } from "react";
import { DoubleSide, type Group } from "three";

import type { Scene3dBlockT, Scene3dObjectT } from "@/lib/chat/blocks-schema";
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
      return <planeGeometry args={[p.width ?? 3, p.height ?? 3]} />;
  }
}

function ObjectNode({ obj, index }: { obj: Scene3dObjectT; index: number }) {
  const ctx = useBlockContext();
  const group = useRef<Group>(null);
  const clock = useRef(0);
  const [hovered, setHovered] = useState(false);

  const base = obj.position ?? [0, 0, 0];

  // 内置动画在 useFrame 里手写（方案 §1.1：不为这几行引动画库）。
  useFrame((_, delta) => {
    const g = group.current;
    if (!g || !obj.animation) return;
    clock.current += delta;
    if (obj.animation === "spin") {
      g.rotation.y += delta * 0.8;
    } else if (obj.animation === "float") {
      g.position.y = base[1] + Math.sin(clock.current * 1.2) * 0.15;
    } else if (obj.animation === "orbit") {
      // 绕原点公转：半径与初始相位取自 position，只动 x/z，不改 y。
      const radius = Math.hypot(base[0], base[2]);
      const phase = Math.atan2(base[2], base[0]) + clock.current * 0.5;
      g.position.x = Math.cos(phase) * radius;
      g.position.z = Math.sin(phase) * radius;
    }
  });

  const clickable = ctx.canAsk && Boolean(obj.name);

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
              ctx.ask(`场景里的「${obj.name}」是什么？展开讲讲它的作用`);
            }
          : undefined
      }
      onPointerOver={clickable ? () => setHovered(true) : undefined}
      onPointerOut={clickable ? () => setHovered(false) : undefined}
    >
      <mesh>
        <Geometry obj={obj} />
        <meshStandardMaterial
          color={resolveScene3dColor(obj.color, index)}
          transparent={obj.opacity !== undefined}
          opacity={obj.opacity ?? 1}
          wireframe={obj.wireframe ?? false}
          // plane 默认单面，翻到背面就消失了；统一双面省得模型操心。
          side={obj.geometry === "plane" ? DoubleSide : undefined}
        />
      </mesh>
      {hovered && <pointLight intensity={0.6} distance={3} />}
    </group>
  );
}

export default function SceneCanvas({ block }: { block: Scene3dBlockT }) {
  return (
    // 透明底（alpha: true）：底色交给卡片 CSS，明暗模式自适应自动成立，
    // 也省掉"材质色跟着模式重建"的一份同步逻辑（方案 §1.3）。
    <div className="h-[360px] w-full overflow-hidden rounded-lg">
      <Canvas
        camera={{ position: block.camera?.position ?? [0, 3, 8], fov: 50 }}
        gl={{ alpha: true, antialias: true }}
        dpr={[1, 2]}
        style={{ background: "transparent" }}
      >
        <ambientLight intensity={0.8} />
        <directionalLight position={[5, 8, 5]} intensity={1.4} />
        {block.objects.map((obj, i) => (
          <ObjectNode key={i} obj={obj} index={i} />
        ))}
        <OrbitControls
          makeDefault
          target={block.camera?.target ?? [0, 0, 0]}
          autoRotate={block.autoRotate ?? false}
          autoRotateSpeed={0.8}
          enablePan={false}
        />
      </Canvas>
    </div>
  );
}
