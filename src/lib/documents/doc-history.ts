/**
 * 文档级撤销/重做（编辑器升级方案 P0，docs/03-文档系统与协作/文档编辑器升级方案.md §5）。
 *
 * 作用域刻意收窄：这里只管**跨视图的结构操作**（块增删移、面板保存、
 * 源码模式进出）——文本框内的连续输入由编辑器内核自己的 undo 管
 * （CodeMirror / 未来的 BlockNote），两边不抢键。
 *
 * 为什么快照整份 content 是安全的：content 是不可变字符串，栈里存的是
 * 引用，内存代价可以忽略；undo 只是把引用交给 `update()`，走既有
 * 防抖保存 + 乐观锁，服务端不需要任何配合。
 *
 * 合并策略：同一来源（source 相同）1 秒窗口内的连续操作合并成一条——
 * 连删三块应该一次 Cmd+Z 回到删之前，而不是退三次。窗口从**第一条**
 * 操作起算（不滚动），持续超过 1 秒的批量会自然断开成多条。
 */
const MAX_DEPTH = 50;
const MERGE_WINDOW_MS = 1000;

interface Entry {
  content: string;
  source: string;
  at: number;
}

export class DocHistory {
  private past: Entry[] = [];
  private future: string[] = [];

  constructor(
    /** 初始内容不进栈：没有更早的状态可回。 */
    private now: () => number = Date.now,
  ) {}

  /** 在执行一个结构操作**之前**记录当前内容。 */
  push(before: string, source: string): void {
    const top = this.past[this.past.length - 1];
    if (top && top.source === source && this.now() - top.at < MERGE_WINDOW_MS) {
      return; // 同源批量：栈顶已经是"这批操作之前"，保留它即可。
    }
    this.past.push({ content: before, source, at: this.now() });
    if (this.past.length > MAX_DEPTH) this.past.shift();
    this.future = []; // 新操作作废重做链（经典语义）。
  }

  /** 返回要恢复的内容；无可撤销时返回 null（调用方原样不动）。 */
  undo(current: string): string | null {
    const top = this.past.pop();
    if (!top) return null;
    this.future.push(current);
    return top.content;
  }

  redo(current: string): string | null {
    const next = this.future.pop();
    if (next === undefined) return null;
    this.past.push({ content: next, source: "redo", at: this.now() });
    return next;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }
}
