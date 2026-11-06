"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";

import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import { BlockPending, Scene3dBlock } from "@/components/render";
import { parseBlocks, type ParsedBlock } from "@/lib/chat/blocks-parser";
import type { Scene3dObjectT, Scene3dPayloadT } from "@/lib/chat/blocks-schema";
import { landing } from "@/content/landing";

/**
 * Landing 的 3D 展示：DNA 双螺旋 + **流式生成模拟**。
 *
 * 与流式 tab 的对等性是刻意设计：3D 场景不是"切过来就整块出现"，而是走
 * 和真实 API 完全相同的链路——用户提问 → 围栏 JSON 按 token 节奏吐出 →
 * `parseBlocks(pending)` 显示与对话页同款的"正在生成"进度 → 围栏闭合后
 * 场景成型。数据源是本地预演文本，只有"token 从哪来"不同（与 LiveDemo
 * 的 demo 剧本同一哲学）。
 *
 * 为什么选 DNA：一眼能看懂、又足够"立体"——两条反向缠绕的链 + 一排碱基对
 * 横档，32 个几何体全靠声明式 JSON 摆出来，比单摆浮笼的"太阳系"更能说明
 * "AI 只声明、渲染器负责"这条协议的能量。
 *
 * payload 在模块级**用循环程序化生成**（链是规则螺旋，手写 32 组坐标不可维护）；
 * BlockSpec.example 保持小而手写（那是给模型的 few-shot），两者分工不同。
 *
 * 交互刻意保持只读：canAsk/canPatch 全 false，与 LiveDemo 的"碰不到用户数据"
 * 同一条规矩。three 仍只在此 tab 被激活、围栏闭合时才下载（Scene3dBlock 内部
 * dynamic）——"等围栏闭合才有东西"恰好和真实流式的体验一致。
 */

const RADIUS = 1.15;
/** 每条链的球数；一圈 12 步，13 个球跨一圈多一点，视觉上缠绕关系最清楚。 */
const STEPS = 13;
const ANGLE_STEP = (Math.PI * 2) / 12;
const Y_STEP = 0.55;

function strand(angleOffset: number, color: string): Scene3dObjectT[] {
  return Array.from({ length: STEPS }, (_, i) => {
    const a = i * ANGLE_STEP + angleOffset;
    return {
      geometry: "sphere",
      params: { radius: 0.28 },
      position: [RADIUS * Math.cos(a), (i - 6) * Y_STEP, RADIUS * Math.sin(a)],
      color,
    };
  });
}

/**
 * 横档（碱基对）：把链 A 第 i 个球与链 B 第 i 个球连起来的细圆柱。
 *
 * cylinder 默认沿 Y 轴，把它的轴对准任意方向 u 需要两步欧拉旋转：
 *   - 绕 Z 转 atan2(-u.x, u.y)：把 Y 轴摆进 XZ 投影方向；
 *   - 绕 X 转 atan2(u.z, hypot(u.x, u.y))：俯仰到真实高度。
 * three 的 Euler 'XYZ' 序是 v' = Rx·Rz·v（Z 先作用），正好是这两步的顺序。
 */
function rung(i: number, color: string): Scene3dObjectT {
  const a = i * ANGLE_STEP;
  const y = (i - 6) * Y_STEP;
  const p1 = [RADIUS * Math.cos(a), y, RADIUS * Math.sin(a)] as const;
  const p2 = [-p1[0], y, -p1[2]] as const; // 链 B 的对应球：绕 Y 轴转 180°
  const u = [p2[0] - p1[0], 0, p2[2] - p1[2]] as const;
  const len = Math.hypot(u[0], u[1], u[2]);
  const nx = u[0] / len;
  const nz = u[2] / len;
  return {
    geometry: "cylinder",
    params: { radiusTop: 0.055, radiusBottom: 0.055, height: len },
    position: [(p1[0] + p2[0]) / 2, y, (p1[2] + p2[2]) / 2],
    rotation: [Math.atan2(nz, Math.hypot(nx, 0)), 0, Math.atan2(-nx, 0)],
    color,
  };
}

const DNA_PAYLOAD: Scene3dPayloadT = {
  caption: "DNA 双螺旋 · 32 个几何体由一份 JSON 声明",
  camera: { position: [0, 0.6, 11.5], target: [0, 0, 0] },
  autoRotate: true,
  objects: [
    ...strand(0, "brand"),
    ...strand(Math.PI, "brand-strong"),
    ...[1, 3, 5, 7, 9, 11].map((i) => rung(i, "neutral-400")),
  ],
};

/** 预演的"模型回复"：围栏文本模块级拼好，按 token 节奏吐出。 */
const FENCE_TEXT = `\`\`\`scene3d\n${JSON.stringify(DNA_PAYLOAD, null, 2)}\n\`\`\``;

/**
 * 把围栏文本切成"token 粒度"的小块（12~27 字符/块，带随机抖动）。
 * 真实 tokenizer 切 JSON 的粒度大致在这个量级；抖动让节奏不像机器。
 * 全文约 3.6K 字符 → 约 200 块 → 20ms/块 ≈ 4 秒，和真实 API 吐 4KB JSON 的体感相仿。
 */
function streamChunks(text: string): string[] {
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const size = 12 + Math.floor(Math.random() * 16);
    chunks.push(text.slice(i, i + size));
    i += size;
  }
  return chunks;
}

/** 只读上下文：landing 上"能看能转，碰不到数据"。 */
const CTX: BlockContextValue = {
  ask: () => {},
  canAsk: false,
  patch: () => {},
  canPatch: false,
  streaming: false,
};

export function Scene3dShowcase({ run }: { run: number }) {
  /** 本轮已吐出的围栏文本。run 由 LiveDemo 持有（重放按钮在滚动区外的底栏）。 */
  const [text, setText] = useState("");

  useEffect(() => {
    const chunks = streamChunks(FENCE_TEXT);
    let i = 0;
    setText("");
    // 20ms/块 ≈ 50 token/s——刻意比真实 API 略慢一点，让"正在生成"看得清。
    const id = setInterval(() => {
      i += 1;
      setText(chunks.slice(0, i).join(""));
      if (i >= chunks.length) clearInterval(id);
    }, 20);
    return () => clearInterval(id);
  }, [run]);

  const done = text.length >= FENCE_TEXT.length;
  const blocks = useMemo(
    () => parseBlocks(text, { pending: !done, messageId: "landing-scene3d" }),
    [text, done],
  );

  return (
    <BlockContextProvider value={CTX}>
      <div className="flex flex-col gap-4 px-6 py-5">
        {/* 预演的用户提问：与流式 tab 的 user 泡同款样式，交代"这段回复在回答什么" */}
        <div className="flex justify-end">
          <div className="max-w-[85%] rounded-2xl rounded-br-md border border-foreground/[0.06] bg-secondary px-4 py-2.5 text-sm leading-relaxed text-foreground">
            <p className="whitespace-pre-wrap">{landing.hero.scene3dPrompt}</p>
          </div>
        </div>

        {/* assistant 主体：走 parseBlocks 真链路——pending 进度条与成型后的场景同源 */}
        <div className="flex justify-start">
          <div className="w-full max-w-[95%] space-y-2">
            {blocks
              .filter((b) => b.kind !== "markdown")
              .map((b) => (
                <SceneDemoBlock key={b.id} block={b} />
              ))}
            {!done && (
              <span className="ml-0.5 inline-block h-4 w-1.5 translate-y-0.5 animate-pulse bg-foreground/40 align-middle" />
            )}
          </div>
        </div>
      </div>
    </BlockContextProvider>
  );
}

/**
 * 围栏只有一种 kind：pending（还没闭合）→ 进度卡；scene3d（闭合）→ 真渲染器。
 * 不渲染 markdown（本场景里只有围栏前后的空段）。
 */
function SceneDemoBlock({ block }: { block: ParsedBlock }) {
  if (block.kind === "pending") {
    return <BlockPending kind={block.fenceKind} received={block.received} />;
  }
  if (block.kind === "scene3d") {
    return <Scene3dBlock block={block} />;
  }
  return null;
}

/** 场景成型后的底部说明 + 重放入口（与 LiveDemo 底部说明同款排版）。状态在 LiveDemo。 */
export function Scene3dReplayBar({ onReplay }: { onReplay: () => void }) {
  return (
    <p className="border-t border-foreground/[0.07] p-3.5 text-center text-xs text-muted-foreground">
      {landing.hero.scene3dHint}{" "}
      <button
        onClick={onReplay}
        className="inline-flex items-center gap-1 text-brand underline underline-offset-2"
      >
        <Loader2 className="size-3" /> 重放
      </button>
    </p>
  );
}
