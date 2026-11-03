/**
 * 流式 delta 的合帧缓冲。
 *
 * 为什么需要它：
 *
 * `/api/chat` 是一个 delta 一行 NDJSON，客户端原来每行一次 `setMessages`，
 * 也就是**每行一次 React 提交 + 一次整段 markdown 解析**。但上游帧率不由我们控制：
 * 演示 provider 是 12ms 一帧（≈83fps），真实网关在突发时更高（一次 `reader.read()`
 * 可能带回十几行）。而屏幕只刷新 60 次/秒，超出刷新率的提交不会多画一帧，
 * 只会白跑一遍解析与 diff。
 *
 * 做法：delta 先攒进缓冲，由调度器（浏览器里是 `requestAnimationFrame`）
 * 每个动画帧提交一次。视觉上仍是连续吐字，提交次数被压到"显示器帧率"。
 *
 * 注意：**它不改变内容语义**。拼接顺序严格等于到达顺序，`content` 仍是原文的全部，
 * 导出 / 版本 / diff / 就地编辑读的仍然是这份最终内容。
 *
 * 调度器做成注入的，是为了单测能用假时钟驱动，不必依赖真实 rAF（见
 * `verify/delta-buffer.test.ts`）。
 */

/** 安排一次提交，返回"取消这次安排"的函数。约定回调异步执行。 */
export type FrameScheduler = (run: () => void) => () => void;

export interface DeltaBuffer {
  /** 追加一段增量；首次追加时才安排一次提交。 */
  push(delta: string): void;
  /**
   * 立刻提交缓冲。
   *
   * **done / abort / 收尾时必须调用**——否则最后一帧文本还在缓冲里，
   * 消息已经标记为 done，表现为"结尾少几个字"。
   */
  flush(): void;
  /** 还没提交的字符数（测试与调试用）。 */
  pending(): number;
}

export function createDeltaBuffer(
  commit: (text: string) => void,
  schedule: FrameScheduler,
): DeltaBuffer {
  let buffered = "";
  /**
   * 是否已经排过一帧。
   *
   * 用布尔而不是 `cancel !== null` 判断：调度器若同步执行回调（测试里很常见），
   * 回调会先把 cancel 置空，随后 `cancel = schedule(...)` 又把一个**已执行完**的
   * 句柄赋回来——之后 push 看到 cancel 非空就不再排帧，整条流会卡住。
   */
  let scheduled = false;
  let cancel: (() => void) | null = null;

  function emit(): void {
    // 空字符串不提交：done 帧、心跳帧都会走到这里，没必要制造一次无意义的渲染。
    if (!buffered) return;
    const text = buffered;
    buffered = "";
    commit(text);
  }

  function flush(): void {
    if (cancel) {
      cancel();
      cancel = null;
    }
    scheduled = false;
    emit();
  }

  return {
    push(delta) {
      if (!delta) return;
      buffered += delta;
      if (scheduled) return;
      scheduled = true;
      cancel = schedule(() => {
        scheduled = false;
        cancel = null;
        emit();
      });
    },
    flush,
    pending: () => buffered.length,
  };
}
