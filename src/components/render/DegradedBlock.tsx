import { AlertTriangle } from "lucide-react";

import type { DegradedBlockT } from "@/lib/chat/blocks-schema";

/**
 * 围栏解析失败的"看得见的降级"。
 *
 * 以前失败只是把整段围栏退回 markdown：用户看到一坨 JSON 源码，既不知道
 * 为什么没渲染、也不知道该改哪里（原因只进了 telemetry，`block.degraded`）。
 * 降级卡片把三件事摆在一起：**哪个块失败、为什么失败、原文是什么**——
 * 排查成本从"猜"降到"读"，用户也可以直接说"按这个错误改一下"让模型自愈。
 *
 * 视觉上刻意低调（虚线边 + 警示图标，不用整块红色）：这是可恢复的软失败，
 * 不是事故；原文默认折叠，避免一屏 JSON 盖过正文。
 */
const KIND_LABEL: Record<string, string> = {
  chart: "图表",
  canvas: "画布",
  table: "表格",
  form: "表单",
  component: "组件",
  artifact: "工件",
  scene3d: "三维场景",
  source: "引用来源",
};

/** 原因码 → 人话。未知码原样展示（事件与 UI 用同一个码，方便对照排查）。 */
const REASON_LABEL: Record<string, string> = {
  json_parse_failed: "JSON 语法错误",
  bare_array: "围栏体是裸数组（缺外壳对象）",
  not_an_object: "围栏体不是 JSON 对象",
  schema_invalid: "参数不合法",
};

export function DegradedBlock({ block }: { block: DegradedBlockT }) {
  const label = KIND_LABEL[block.blockKind] ?? block.blockKind;
  const reason = REASON_LABEL[block.reason] ?? block.reason;

  return (
    <div className="my-3 rounded-xl border border-dashed border-foreground/20 bg-card/60 p-3.5">
      <div className="flex items-start gap-2">
        <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 text-xs leading-relaxed">
          <p className="text-foreground">
            「{label}」块没有渲染出来：
            <span className="text-muted-foreground">{reason}</span>
          </p>
          {block.issues.length > 0 ? (
            <ul className="mt-1 space-y-0.5 text-muted-foreground">
              {block.issues.map((issue, i) => (
                <li key={i} className="font-mono text-[11px] break-words">
                  {issue}
                </li>
              ))}
            </ul>
          ) : null}
          <p className="mt-1.5 text-[11px] text-muted-foreground/80">
            可以让 AI 按上面的错误重写一次；原文保留在下方，改好参数贴回去也能恢复。
          </p>
        </div>
      </div>

      <details className="group mt-2">
        <summary className="cursor-pointer list-none text-[11px] text-muted-foreground/70 transition-colors hover:text-muted-foreground">
          查看原始内容
        </summary>
        <pre className="mt-1.5 max-h-64 overflow-auto rounded-lg border border-foreground/10 bg-muted/40 p-2.5 font-mono text-[11px] leading-relaxed text-muted-foreground">
          {block.source}
        </pre>
      </details>
    </div>
  );
}
