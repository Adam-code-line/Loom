"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";

import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import { BlockPending, Scene3dBlock } from "@/components/render";
import { parseBlocks, type ParsedBlock } from "@/lib/chat/blocks-parser";
import type { Scene3dObjectT, Scene3dPayloadT } from "@/lib/chat/blocks-schema";
import { landing } from "@/content/landing";

/**
 * Landing 的 3D 展示：「织机 · 一匹绸缎」。
 *
 * 为什么是它（而不是 DNA / 太阳系这类常见 3D demo）：
 *   1. **和品牌同构**——Loom 本义织机，Hero 文案"把对话编织成任意界面"；
 *   2. **有明确的寓意**——底下一整匹品牌色的绸缎随波起伏（wave 动画，
 *      波峰从中心向外传播），一枚梭子边自旋边绕织面巡行——AI 正在织；
 *   3. **顺带展示协议的含金量**——整面波动是 wave 动画的渲染器语义
 *      （顶点位移 + 法线重算），AI 只声明 `plane + waveAmp/waveFreq +
 *      segmentsX/Y` 五个数字。"AI 只声明、渲染器负责"在这里最直观。
 *
 * payload 模块级常量（对象少，直接手写比循环清晰）；BlockSpec.example 保持
 * 小而手写（给模型的 few-shot），两者分工不同。
 *
 * 交互刻意只读（canAsk/canPatch 全 false），遵守 landing"能看能玩、
 * 碰不到数据"的规矩。流式链路说明见文件底部组件注释。
 */

/** 绸面的公共参数：实色层与线框织纹层必须完全一致，波形才同步。 */
const CLOTH = {
  width: 10,
  height: 10,
  segmentsX: 32,
  segmentsY: 32,
  waveAmp: 0.5,
  waveFreq: 1.5,
} as const;

const LOOM_PAYLOAD: Scene3dPayloadT = {
  caption: "织机 · 一匹品牌色的绸缎随波起伏（线框是织纹），梭子边自旋边绕面巡行",
  camera: { position: [6.5, 4.5, 8.5], target: [0, 0.5, 0] },
  autoRotate: true,
  objects: [
    // 绸面本体：plane 平放（Rx(-π/2) 后局部 +z 朝上），wave 做整面顶点位移
    {
      geometry: "plane",
      params: { ...CLOTH },
      rotation: [-Math.PI / 2, 0, 0],
      animation: ["wave"],
      color: "brand-strong",
    },
    // 织纹层：同参数同波函数的线框面，浮在绸面上方一点点——
    // 顶点位移只由局部坐标与共享时钟决定，两层天然同步，像绷着的经线。
    {
      geometry: "plane",
      params: { ...CLOTH },
      position: [0, 0.06, 0],
      rotation: [-Math.PI / 2, 0, 0],
      animation: ["wave"],
      wireframe: true,
      opacity: 0.3,
      color: "neutral-300",
    },
    // 梭子：实心 + 线框幽灵各一层，["orbit","spin"] 组合动画——
    // 绕织面巡行（约 12 秒一圈）的同时自旋。orbit 不改 y，高度恒定；
    // 两层同 position、同动画组合，所以永远同心同步。
    {
      geometry: "knot",
      params: { radius: 0.7, tube: 0.24 },
      position: [2.2, 2.2, 0],
      animation: ["orbit", "spin"],
      color: "brand",
    },
    {
      geometry: "knot",
      params: { radius: 0.7, tube: 0.24 },
      position: [2.2, 2.2, 0],
      scale: 1.4,
      wireframe: true,
      opacity: 0.15,
      animation: ["orbit", "spin"],
      color: "neutral-400",
    },
  ],
};

/** 预演的"模型回复"：围栏文本模块级拼好，按 token 节奏吐出。 */
const FENCE_TEXT = `\`\`\`scene3d\n${JSON.stringify(LOOM_PAYLOAD, null, 2)}\n\`\`\``;

/**
 * 把围栏文本切成"token 粒度"的小块（10~21 字符/块，带随机抖动）。
 * 抖动让节奏不像机器；这份 payload 只有 4 个对象、围栏约 1.2K 字符 →
 * 约 75 块 → 16ms/块 ≈ 1.2 秒——比真实 API 快，但"逐字织出"看得清。
 */
function streamChunks(text: string): string[] {
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const size = 10 + Math.floor(Math.random() * 12);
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
    // 16ms/块 ≈ 60 token/s——比真实 API 略快，landing 上不等人才留得住人。
    const id = setInterval(() => {
      i += 1;
      setText(chunks.slice(0, i).join(""));
      if (i >= chunks.length) clearInterval(id);
    }, 16);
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
