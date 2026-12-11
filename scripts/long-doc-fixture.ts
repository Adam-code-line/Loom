/**
 * 长文派生性能的共用输入。
 *
 * `pnpm doc:perf` 基准与 `verify/doc-perf.test.ts` 的性能阈值必须用同一份
 * 文本，否则两边测的不是同一条链路的同一组输入。改这里等于同时改两边。
 */
export function makeLongDoc(targetChars: number): string {
  const parts: string[] = [];
  let size = 0;
  let index = 0;
  while (size < targetChars) {
    const block =
      index % 10 === 0
        ? `## 第 ${index} 节`
        : index % 7 === 0
          ? "```ts\nconst value = 1;\nconsole.log(value);\n```"
          : `第 ${index} 段：` +
            "这是一个用于长文基准测试的段落，包含一些中文、English words 和 123 数字。".repeat(2);
    parts.push(block);
    size += block.length + 2;
    index += 1;
  }
  return parts.join("\n\n");
}
