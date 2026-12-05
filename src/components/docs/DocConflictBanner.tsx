"use client";

import { AlertTriangle } from "lucide-react";

/**
 * 保存冲突与多标签页预警（P0 §5.3）。
 *
 * 两个提示互斥：预警在冲突发生**之前**说"有别人在改"，冲突条则是已经
 * 409 了，必须让用户二选一后才能继续保存。
 */
export function DocConflictBanner({
  peerNote,
  conflict,
  onTakeServer,
  onOverwrite,
}: {
  /** 另一个标签页刚保存过（静默 6 秒后由 DocEditor 撤下）。 */
  peerNote: boolean;
  /** 当前保存已被服务端拒绝（409）。 */
  conflict: boolean;
  onTakeServer: () => void;
  onOverwrite: () => void;
}) {
  return (
    <>
      {peerNote && !conflict ? (
        <div className="mt-3 rounded-lg border border-brand/30 bg-brand/[0.06] px-3 py-2 text-xs text-foreground">
          另一个标签页刚保存过这篇文档。继续编辑的话，保存时会先让你选择「以服务端为准」或「用我的覆盖」。
        </div>
      ) : null}

      {conflict ? (
        <div className="mt-3 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-xs leading-relaxed text-foreground">
          <span className="inline-flex items-center gap-1 font-medium">
            <AlertTriangle className="size-3.5 text-destructive" />
            这份文档在别处改过了
          </span>
          <span className="ml-1 text-muted-foreground">
            你的改动还在，但直接保存会覆盖掉另一处的版本。先选一个：
          </span>
          <span className="mt-2 flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onTakeServer}
              className="rounded-md border border-foreground/12 bg-card px-2 py-1 text-2xs font-medium text-foreground shadow-panel transition hover:border-foreground/25 hover:border-foreground/25"
            >
              以服务端为准
            </button>
            <button
              type="button"
              onClick={onOverwrite}
              className="rounded-md border border-destructive/30 px-2 py-1 text-2xs font-medium text-destructive transition hover:bg-destructive/10"
            >
              用我的覆盖
            </button>
          </span>
        </div>
      ) : null}
    </>
  );
}
