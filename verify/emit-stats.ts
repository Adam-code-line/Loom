/**
 * 组件块成功率汇总：**读日志**，不接指标系统。
 *
 *   npx tsx verify/emit-stats.ts logs/loom.log        # 读文件
 *   LOOM_LOG_FILE=./logs/loom.log pnpm start           # 先这样落盘
 *   cat logs/loom.log | npx tsx verify/emit-stats.ts   # 或走 stdin
 *
 * 输出 `component.emit` 各 outcome 的计数与成功率，外加按 blockKind 的分解
 * 和最常见的失败原因——用来回答"提示词/清单改了之后是不是真的变好了"。
 *
 * 为什么是脚本而不是 Prometheus：现在的日志量是"一天几十到几百条"，
 * `grep` 够用；等指标系统有用武之地时（每天几千条、要长期趋势和告警）再换
 * P2 也不迟（见 `docs/可观测性方案.md` §6）。
 */

import { readFileSync } from "node:fs";

// 有参数就读文件，没有就读 stdin（fd 0）——方便直接管道接过来。
// 去掉 BOM：否则第一行 JSON 解析失败，最前面那条事件会悄悄丢掉。
const text = readFileSync(process.argv[2] ?? 0, "utf8").replace(/^﻿/, "");

/** 只关心组件块：它是"块由工具产出"那条路的主战场。 */
const emits = text
  .split("\n")
  .map((line) => {
    try {
      return JSON.parse(line) as Record<string, unknown>;
    } catch {
      // 非 JSON 的行（pino-pretty 的输出、Next 的启动日志）直接跳过。
      return null;
    }
  })
  .filter((r): r is Record<string, unknown> => r?.event === "component.emit");

function tally(pick: (r: Record<string, unknown>) => string): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const r of emits) {
    const key = pick(r);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]);
}

const outcome = tally((r) => String(r.outcome ?? "?"));
const ok = outcome.find(([k]) => k === "ok")?.[1] ?? 0;
const total = emits.length;
const pct = (n: number) => (total ? ((n / total) * 100).toFixed(1) : "0.0");

console.log(
  `component.emit 共 ${total} 次，成功 ${ok} 次（${pct(ok)}%）\n`,
);
for (const [k, n] of outcome) {
  console.log(`  ${k.padEnd(16)} ${String(n).padStart(5)}  ${pct(n)}%`);
}

console.log("\n按 blockKind：");
for (const [k, n] of tally((r) => String(r.blockKind ?? "?"))) {
  console.log(`  ${k.padEnd(16)} ${String(n).padStart(5)}`);
}

const reasons = tally((r) =>
  r.outcome === "ok" ? "-" : `${r.outcome}:${String(r.reason ?? "?").slice(0, 40)}`,
).filter(([k]) => k !== "-");
if (reasons.length > 0) {
  console.log("\n失败原因：");
  for (const [k, n] of reasons.slice(0, 10)) {
    console.log(`  ${k.padEnd(48)} ${n}`);
  }
}

if (total === 0) {
  console.log(
    "\n（没有 component.emit 事件：确认日志来源，或模型压根没走工具那条路）",
  );
}
