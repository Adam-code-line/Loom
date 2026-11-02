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
 * 断言语义不变：**验证行为契约，不做 mock**（见 `docs/测试体系方案.md` §5）。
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
