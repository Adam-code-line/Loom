/**
 * `verify/` 的公共断言入口：**一条 `check` = 一条 vitest test**。
 *
 * 换 Vitest 之前，每个脚本都自己抄一份 `let failed = 0` + `function check()` +
 * `console.log(全部通过)` + `process.exit()`（12 份）。现在统一到这里，
 * 断言内容一行不改，换来的是：
 *
 *   - 每个断言有自己的名字（`-t` 可以按名过滤、失败时定位到具体哪一条）
 *   - 失败有期望/实际对比与堆栈
 *   - watch、只跑失败项、并发、覆盖率、JUnit 报告
 *
 * `check()` 是在**收集阶段**被调用的（脚本的顶层代码 / `await main()`），
 * 所以它在里面 `test()` 注册是合法的；Vitest 允许顶层 await，
 * 因此异步脚本也能这样用（见 `_probe` 的历史结论：await 之后注册照样生效）。
 *
 * 断言语义不变：**验证行为契约，不做 mock**（见 `docs/06-工程与基础设施/测试体系方案.md` §5）。
 * 第三个参数 `detail` 是失败时的上下文，请继续写人话。
 */
import { expect, test } from "vitest";

export function check(name: string, ok: boolean, detail?: string): void {
  test(name, () => {
    // 期望值永远是 true：这里的断言是"这条契约成立吗"，
    // `detail` 负责说清楚不成立时实际是什么。
    expect(ok, detail ? `${name}\n  ${detail}` : name).toBe(true);
  });
}

/** `undefined` = 这个变量在这段里不该存在（见 withEnv 里的注释）。 */
type EnvPatch = Record<string, string | undefined>;

/**
 * 临时改 `process.env`，**跑完一定恢复**（同步 / 异步都可以）。
 *
 * 为什么要有它：17 处环境变量改动原本是手写"改 → 用 → 清理"，三个隐患：
 *
 *   1. 清理写在最后一行，**中途抛错就漏**（现在每个文件独立进程，所以还没炸过，
 *      但 watch 重跑会带着脏环境）；
 *   2. `delete` ≠ 恢复原值：`.env.local` 里真设了这个变量时，跑完就被删了，
 *      第二次跑的初始条件已经不一样了；
 *   3. 手写 `process.env.X = before` 更糟——`before` 是 `undefined` 时 Node 会
 *      强转成**字符串 "undefined"**（真值！），于是"没配"变成"配了个垃圾值"。
 *
 * 用法（环境状态跟着代码块走，读起来就知道这段依赖什么）：
 *
 *   const models = await withEnv({ CUSTOM_OPENAI_MODELS: "a,b" }, () => provider.listModels());
 */
export function withEnv<T>(patch: EnvPatch, fn: () => T): T {
  const saved = new Map<string, string | undefined>();
  for (const key of Object.keys(patch)) saved.set(key, process.env[key]);

  const apply = (values: EnvPatch) => {
    for (const [key, value] of Object.entries(values)) {
      // 清掉一个变量只能 delete：赋 undefined 会被 Node 强转成 "undefined" 字符串。
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };

  apply(patch);
  let out: T;
  try {
    out = fn();
  } catch (e) {
    apply(Object.fromEntries(saved));
    throw e;
  }
  // 异步的话必须等它跑完再恢复，否则环境会在 await 中途被还原。
  if (out instanceof Promise) {
    return out.finally(() => apply(Object.fromEntries(saved))) as T;
  }
  apply(Object.fromEntries(saved));
  return out;
}
