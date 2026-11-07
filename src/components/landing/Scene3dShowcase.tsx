"use client";

import { useEffect, useMemo, useState } from "react";
import { Loader2 } from "lucide-react";

import { BlockContextProvider, type BlockContextValue } from "@/components/render/block-context";
import { BlockPending, Scene3dBlock } from "@/components/render";
import { parseBlocks, type ParsedBlock } from "@/lib/chat/blocks-parser";
import type { Scene3dObjectT, Scene3dPayloadT } from "@/lib/chat/blocks-schema";
import { landing } from "@/content/landing";

/**
 * Landing 的 3D 展示：同一个流式播放器，装两份 payload——
 *
 *   - loom「织机 · 一匹绸缎」：原语 + wave 动画（见 LOOM_PAYLOAD 注释）；
 *   - villager「MC 经典村民小屋」：体素结构 + voxel AO（见 VILLAGER_LAYERS）。
 *
 * LiveDemo 顶栏 tab 切换，两者走同一条链路（parseBlocks pending → 真渲染器）。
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

// === 演示二：「MC 经典村民小屋」（体素）══════════════════════════════

/**
 * 十层字符画：9×9 网格，小屋占中间 7×7，出檐一层用满幅。
 * 每个字符一个方块，"." 为空位——坐标由字符位置算出，全 payload
 * 没有一个手写坐标，这正是体素表示法的卖点。
 *
 * 结构（MC 村民小屋的加高版）：
 *   y0 圆石基座圈 + 橡木地板 → y1/y2 橡木墙 + 原木角柱 + 门（两格）+ 玻璃窗
 *   → y3 上段高窗排 → y4 顶部素墙带 → y5 云杉屋顶出檐（9×9）
 *   → y6~y9 阶梯收顶（7×7 / 5×5 / 3×3 / 脊）。
 * 配色取自 MC 材质：圆石灰、橡木板 #BC9862、原木深棕、玻璃淡蓝、深色屋顶。
 */
const rows = (...r: string[]) => r.join("\n");

const VILLAGER_LAYERS = [
  // y0 基座与地板
  rows(
    ".........",
    ".ccccccc.",
    ".cpppppc.",
    ".cpppppc.",
    ".cpppppc.",
    ".cpppppc.",
    ".cpppppc.",
    ".ccccccc.",
    ".........",
  ),
  // y1 墙体 + 门（下半）
  rows(
    ".........",
    ".lppdppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".........",
  ),
  // y2 门（上半）+ 侧窗与后窗
  rows(
    ".........",
    ".lppdppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".gpppppg.",
    ".lpppppl.",
    ".lpppppl.",
    ".lppgppl.",
    ".........",
  ),
  // y3 上段高窗排（加高层，窗位与 y2 对齐）
  rows(
    ".........",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".gpppppg.",
    ".lpppppl.",
    ".lpppppl.",
    ".lppgppl.",
    ".........",
  ),
  // y4 顶部素墙带（檐下收束一圈，无窗）
  rows(
    ".........",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".lpppppl.",
    ".........",
  ),
  // y5 屋檐（9×9 出檐一格）
  rows(
    "rrrrrrrrr",
    "rrrrrrrrr",
    "rrrrrrrrr",
    "rrrrrrrrr",
    "rrrrrrrrr",
    "rrrrrrrrr",
    "rrrrrrrrr",
    "rrrrrrrrr",
    "rrrrrrrrr",
  ),
  // y6~y9 阶梯收顶
  rows(
    ".........",
    ".rrrrrrr.",
    ".rrrrrrr.",
    ".rrrrrrr.",
    ".rrrrrrr.",
    ".rrrrrrr.",
    ".rrrrrrr.",
    ".rrrrrrr.",
    ".........",
  ),
  rows(
    ".........",
    ".........",
    "..rrrrr..",
    "..rrrrr..",
    "..rrrrr..",
    "..rrrrr..",
    "..rrrrr..",
    ".........",
    ".........",
  ),
  rows(
    ".........",
    ".........",
    ".........",
    "...rrr...",
    "...rrr...",
    "...rrr...",
    ".........",
    ".........",
    ".........",
  ),
  rows(
    ".........",
    ".........",
    ".........",
    ".........",
    "....r....",
    ".........",
    ".........",
    ".........",
    ".........",
  ),
];

const VILLAGER_PAYLOAD: Scene3dPayloadT = {
  caption:
    "MC 经典村民小屋——410 块方块全部由十层字符画声明，圆石基座、橡木墙与阶梯屋顶，棱角阴影是渲染器烘焙的 voxel AO",
  // 相机交给渲染器按内容包围盒自动取景（自动取景的现身说法）；
  // 纯体素场景 objects 为空数组（schema：objects 与 voxelStructures 二选一）
  autoRotate: true,
  objects: [],
  voxelStructures: [
    {
      name: "村民小屋",
      origin: [-2.25, 0, -2.25],
      cellSize: 0.5,
      legend: {
        c: "#8C8C8C",
        p: "#BC9862",
        l: "#6B5233",
        d: "#3E2D18",
        g: "#C3DDF0",
        r: "#503826",
      },
      names: {
        c: "圆石基座",
        p: "橡木墙",
        l: "原木角柱",
        d: "橡木门",
        g: "玻璃窗",
        r: "云杉屋顶",
      },
      layers: VILLAGER_LAYERS,
    },
  ],
};

/**
 * 两个演示：同一个流式播放器、同一套协议，只换提问与 payload。
 * loom = 织机绸缎（原语 + wave），villager = MC 小屋（体素 + AO）。
 */
export const SCENE3D_DEMOS = {
  loom: {
    prompt: landing.hero.scene3dPrompt,
    hint: landing.hero.scene3dHint,
    payload: LOOM_PAYLOAD,
  },
  villager: {
    prompt: landing.hero.voxelPrompt,
    hint: landing.hero.voxelHint,
    payload: VILLAGER_PAYLOAD,
  },
} as const;

export type Scene3dDemoKind = keyof typeof SCENE3D_DEMOS;

const fenceOf = (demo: Scene3dDemoKind) =>
  `\`\`\`scene3d\n${JSON.stringify(SCENE3D_DEMOS[demo].payload, null, 2)}\n\`\`\``;

/**
 * 把围栏文本切成"token 粒度"的小块。节奏目标**全程约 1.5 秒**
 * （≈90 块 × 16ms），与 payload 大小无关——绸缎围栏 1.2K、小屋 3K，
 * 观感一致：块粒度按文本长度自适应并带随机抖动，抖动让节奏不像机器。
 */
function streamChunks(text: string): string[] {
  const base = Math.max(6, Math.ceil(text.length / 90));
  const chunks: string[] = [];
  let i = 0;
  while (i < text.length) {
    const size = Math.max(4, Math.round(base * (0.7 + Math.random() * 0.6)));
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

export function Scene3dShowcase({
  run,
  demo = "loom",
}: {
  run: number;
  demo?: Scene3dDemoKind;
}) {
  /** 围栏文本按 demo 模块级拼好；run 由 LiveDemo 持有（重放按钮 +1 重流）。 */
  const fenceText = useMemo(() => fenceOf(demo), [demo]);
  /** 本轮已吐出的围栏文本。 */
  const [text, setText] = useState("");

  useEffect(() => {
    const chunks = streamChunks(fenceText);
    let i = 0;
    setText("");
    // 16ms/块 ≈ 60 token/s——比真实 API 略快，landing 上不等人才留得住人。
    const id = setInterval(() => {
      i += 1;
      setText(chunks.slice(0, i).join(""));
      if (i >= chunks.length) clearInterval(id);
    }, 16);
    return () => clearInterval(id);
  }, [run, fenceText]);

  const done = text.length >= fenceText.length;
  const blocks = useMemo(
    () => parseBlocks(text, { pending: !done, messageId: `landing-scene3d-${demo}` }),
    [text, done, demo],
  );

  return (
    <BlockContextProvider value={CTX}>
      <div className="flex flex-col gap-4 px-6 py-5">
        {/* 预演的用户提问：与流式 tab 的 user 泡同款样式，交代"这段回复在回答什么" */}
        <div className="flex justify-end">
          <div className="max-w-[85%] rounded-2xl rounded-br-md border border-foreground/[0.06] bg-secondary px-4 py-2.5 text-sm leading-relaxed text-foreground">
            <p className="whitespace-pre-wrap">{SCENE3D_DEMOS[demo].prompt}</p>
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
export function Scene3dReplayBar({
  onReplay,
  hint,
}: {
  onReplay: () => void;
  hint: string;
}) {
  return (
    <p className="border-t border-foreground/[0.07] p-3.5 text-center text-xs text-muted-foreground">
      {hint}{" "}
      <button
        onClick={onReplay}
        className="inline-flex items-center gap-1 text-brand underline underline-offset-2"
      >
        <Loader2 className="size-3" /> 重放
      </button>
    </p>
  );
}
