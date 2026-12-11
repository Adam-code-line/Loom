"use client";

import nextDynamic from "next/dynamic";
import { Component, useEffect, useState, type ReactNode } from "react";

import type { Scene3dBlockT } from "@/lib/chat/blocks-schema";
import { voxelSummary } from "@/lib/chat/voxel";
import { logEventOnce } from "@/lib/observability";

/**
 * scene3d 块渲染器宿主（方案：`docs/02-3D与世界块/Three.js三维能力方案.md` §1.2 / §2.3）。
 *
 * 这一层刻意保持很薄，它只做三件事，three 本体全部在 dynamic 边界之后：
 *
 *   1. **WebGL 探测**：不可用 → 降级卡片（说明 + 对象清单文字），打事件。
 *      哲学与 blocks-parser 一致：静默失效必须可感知，但不打断主流程。
 *   2. **动态加载**：`next/dynamic({ ssr: false })` 把 three / R3F / drei
 *      关进独立 chunk —— 不出现 scene3d 块就永远不下载，对话与文档首屏零增量。
 *      注意：ssr:false 的 dynamic 必须写在客户端组件里（Next 15 App Router 限制），
 *      本文件的 "use client" 就是为这个。
 *   3. **错误边界**：chunk 加载失败 / R3F 运行时抛错 → 降级卡片，打事件。
 *
 * 交互降级（点击对象追问）不在这层判断：SceneCanvas 里用 useBlockContext()
 * 探测 canAsk，文档页 / 分享页拿不到对话上下文时自动退化成纯展示 ——
 * 与 ChartBlock 在四种渲染环境下复用是同一模式。
 */

/** WebGL 可用性探测：建一个离屏 canvas 试拿上下文，只做一次。 */
function supportsWebGL(): boolean {
  try {
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") ?? canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

function SceneSkeleton() {
  return (
    <div className="h-[360px] w-full animate-pulse rounded-lg bg-foreground/5" />
  );
}

/** 对象 + 体素结构的文字摘要（WebGL 降级与打印降级共用；体素部分在 voxel.ts 可测）。 */
function objectSummary(block: Scene3dBlockT): string {
  const parts: string[] = [];
  const objects = block.objects
    .map((obj) => `${obj.name ?? obj.geometry}（${obj.geometry}）`)
    .join("、");
  if (objects) parts.push(`对象：${objects}`);
  if (block.voxelStructures?.length) parts.push(voxelSummary(block.voxelStructures));
  return parts.join("；");
}

/** 降级卡片：说明文字 + 对象清单（payload 的文字摘要）。 */
function SceneFallback({ block, reason }: { block: Scene3dBlockT; reason: string }) {
  return (
    <div className="rounded-lg border border-dashed border-foreground/15 bg-foreground/[0.03] p-4">
      <div className="mb-2 text-sm font-medium text-foreground">{reason}</div>
      <div className="text-xs text-muted-foreground">
        这个环境不支持渲染三维场景。场景内容：{objectSummary(block)}
      </div>
    </div>
  );
}

/** chunk 加载失败 / R3F 运行时抛错的兜底。只记结构与原因，不记内容。 */
class SceneErrorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    // key 带上 reason：同一原因只打一次，不同原因各打一条。
    logEventOnce(`scene3d.render:${message.slice(0, 80)}`, "scene3d.render", {
      result: "chunk_error",
      reason: message.slice(0, 120),
    });
  }
  render() {
    if (this.state.failed) {
      return (
        <div className="rounded-lg border border-dashed border-foreground/15 bg-foreground/[0.03] p-4 text-sm text-muted-foreground">
          三维场景加载失败，请刷新重试。
        </div>
      );
    }
    return this.props.children;
  }
}

const SceneCanvas = nextDynamic(() => import("./scene3d/SceneCanvas"), {
  ssr: false,
  loading: () => <SceneSkeleton />,
});

export function Scene3dBlock({ block }: { block: Scene3dBlockT }) {
  // probing 态（服务端 + 客户端首帧）渲染骨架：与 SSR 输出一致，避免 hydration 抖动。
  const [status, setStatus] = useState<"probing" | "ok" | "unsupported">("probing");

  useEffect(() => {
    setStatus(supportsWebGL() ? "ok" : "unsupported");
  }, []);

  useEffect(() => {
    if (status !== "unsupported") return;
    logEventOnce("scene3d.render:webgl_unsupported", "scene3d.render", {
      result: "webgl_unsupported",
      objects: block.objects.length,
    });
    // block.objects.length 是结构字段（对象个数），不是内容。
  }, [status, block.objects.length]);

  return (
    <div className="my-3 rounded-xl border border-foreground/10 bg-card p-4 shadow-panel">
      <SceneErrorBoundary>
        {status === "ok" ? (
          <>
            {/* WebGL canvas 的打印行为取决于浏览器（可能整块消失），打印时隐藏（方案 §3.6） */}
            <div className="print:hidden">
              <SceneCanvas block={block} />
            </div>
            {/* 打印降级：用文字摘要替代画布。WebGL 不可用的降级卡不在 print:hidden 里，照常打印 */}
            <div className="hidden print:block">
              <div className="rounded-lg border border-dashed border-foreground/15 p-3 text-xs text-muted-foreground">
                三维场景：{objectSummary(block)}
                {block.caption ? `。${block.caption}` : ""}
              </div>
            </div>
          </>
        ) : (
          <SceneFallback
            block={block}
            reason={status === "probing" ? "正在检查渲染环境…" : "无法启动 WebGL"}
          />
        )}
      </SceneErrorBoundary>
      {block.caption && (
        <div className="mt-2 text-xs text-muted-foreground">{block.caption}</div>
      )}
    </div>
  );
}
