/**
 * 合帧缓冲的纯逻辑自检（不需要 React / 浏览器）。
 *
 *   npx vitest run verify/delta-buffer.test.ts
 *
 * 覆盖的是"不丢字"和"不重复提交"这两条契约：
 *   1. 一帧内多次 push 只提交一次，内容按到达顺序拼接
 *   2. 提交后再次 push 要能重新排帧（不能卡死）
 *   3. 手动 flush 会取消挂起并立刻提交（done / abort / 收尾都靠它）
 *   4. 空缓冲不制造无意义提交
 *
 * 用假调度器而不是真 rAF：真 rAF 依赖浏览器帧，测试里没法确定何时触发，
 * 也无法断言"只排了一帧"。
 */
import { check } from "./_harness";
import { createDeltaBuffer } from "../src/lib/chat/delta-buffer";

/** 手动驱动的调度器：push 只入队，`tick()` 才执行，能断言排队数量。 */
function fakeScheduler() {
  const queue: Array<() => void> = [];
  return {
    schedule(run: () => void): () => void {
      queue.push(run);
      return () => {
        const at = queue.indexOf(run);
        if (at >= 0) queue.splice(at, 1);
      };
    },
    tick(): void {
      // 先取快照再执行：回调里可能又把新的任务排进来，不能在同一帧里跑掉。
      const due = queue.splice(0, queue.length);
      for (const run of due) run();
    },
    pendingFrames: () => queue.length,
  };
}

{
  const frames = fakeScheduler();
  const commits: string[] = [];
  const buffer = createDeltaBuffer((text) => commits.push(text), frames.schedule);

  buffer.push("a");
  buffer.push("b");
  buffer.push("c");

  check(
    "同一帧内多次 push 只排一次提交",
    frames.pendingFrames() === 1,
    `实际排了 ${frames.pendingFrames()} 帧`,
  );
  check("提交前不会提前吐出文本", commits.length === 0, `已提交 ${commits.length} 次`);
  check("缓冲里攒着全部字符", buffer.pending() === 3, `pending=${buffer.pending()}`);

  frames.tick();
  check(
    "到点后一次提交、顺序不变",
    commits.length === 1 && commits[0] === "abc",
    `commits=${JSON.stringify(commits)}`,
  );
  check("提交后缓冲清空", buffer.pending() === 0, `pending=${buffer.pending()}`);
}

{
  const frames = fakeScheduler();
  const commits: string[] = [];
  const buffer = createDeltaBuffer((text) => commits.push(text), frames.schedule);

  buffer.push("x");
  frames.tick();
  buffer.push("y");
  frames.tick();

  check(
    "提交之后能重新排帧（不会因旧句柄卡死）",
    commits.join("") === "xy",
    `commits=${JSON.stringify(commits)}`,
  );
}

{
  const frames = fakeScheduler();
  const commits: string[] = [];
  const buffer = createDeltaBuffer((text) => commits.push(text), frames.schedule);

  buffer.push("abc");
  buffer.flush();

  check(
    "flush 取消挂起的帧并立刻提交",
    commits.length === 1 && commits[0] === "abc" && frames.pendingFrames() === 0,
    `commits=${JSON.stringify(commits)} frames=${frames.pendingFrames()}`,
  );

  // 取消掉的回调即便被外部误触发，也不能重复提交（队列已空 → tick 什么都不做）。
  frames.tick();
  check("flush 之后不会再补交一次", commits.length === 1, `commits=${JSON.stringify(commits)}`);
}

{
  const frames = fakeScheduler();
  const commits: string[] = [];
  const buffer = createDeltaBuffer((text) => commits.push(text), frames.schedule);

  buffer.push("");
  check("空 delta 不排帧", frames.pendingFrames() === 0, `frames=${frames.pendingFrames()}`);

  buffer.flush();
  check("空缓冲 flush 不产生提交", commits.length === 0, `commits=${JSON.stringify(commits)}`);
}

{
  const frames = fakeScheduler();
  const commits: string[] = [];
  const buffer = createDeltaBuffer((text) => commits.push(text), frames.schedule);

  buffer.push("第一段");
  buffer.push("，第二段");
  buffer.flush();
  buffer.push("，尾巴");
  buffer.flush();

  check(
    "done 帧前 flush、之后再 flush 的拼接结果完整",
    commits.join("") === "第一段，第二段，尾巴",
    `commits=${JSON.stringify(commits)}`,
  );
}
