/**
 * 每日简报成本闸回归（docs/04-知识区与Wiki/今日上下文重构方案.md §5.4 P0）。
 *
 * 只测纯判据，不连库：闸门的价值全在「什么情况下不跑模型」，
 * 那部分是纯函数，改错了这里先红。
 *
 * 跑法：pnpm verify -- brief-gate
 */
import {
  BRIEF_WINDOW_DAYS,
  COLD_START_MIN_DOCS,
  decideBriefGate,
  type BriefGateInput,
} from "../src/lib/agent/brief-gate";

import { check } from "./_harness";

const base: BriefGateInput = {
  totalDocs: 10,
  updatedInWindow: 2,
  pendingProposals: 0,
  inboxDrafts: 0,
};

check(
  "常量同源：窗口 2 天 / 冷启动 3 篇（与 precompute 收敛为同一处）",
  BRIEF_WINDOW_DAYS === 2 && COLD_START_MIN_DOCS === 3,
  `window=${BRIEF_WINDOW_DAYS} coldStart=${COLD_START_MIN_DOCS}`,
);

check(
  "有更新 → 跑（ok）",
  decideBriefGate(base).run === true && decideBriefGate(base).reason === "ok",
);

check(
  "空库（正式文档 < 冷启动阈值）→ 不跑（cold_start）",
  (() => {
    const d = decideBriefGate({ ...base, totalDocs: COLD_START_MIN_DOCS - 1, updatedInWindow: 0 });
    return d.run === false && d.reason === "cold_start";
  })(),
);

check(
  "cold_start 优先于 quiet：空库且无变化也归为 cold_start（新用户不该看到「今天没有变化」）",
  (() => {
    const d = decideBriefGate({
      totalDocs: 0,
      updatedInWindow: 0,
      pendingProposals: 0,
      inboxDrafts: 0,
    });
    return d.run === false && d.reason === "cold_start";
  })(),
);

check(
  "库已建起来但窗口内无更新、无待办 → 不跑（quiet）",
  (() => {
    const d = decideBriefGate({
      ...base,
      updatedInWindow: 0,
      pendingProposals: 0,
      inboxDrafts: 0,
    });
    return d.run === false && d.reason === "quiet";
  })(),
);

check(
  "无更新但有待签收提案 → 仍要跑（quiet 需要三处都空）",
  decideBriefGate({ ...base, updatedInWindow: 0, pendingProposals: 1 }).run === true,
);

check(
  "无更新但有收件箱草稿 → 仍要跑",
  decideBriefGate({ ...base, updatedInWindow: 0, inboxDrafts: 1 }).run === true,
);

check(
  "恰好等于冷启动阈值（3 篇）+ 有更新 → 跑（边界不小于）",
  decideBriefGate({ ...base, totalDocs: COLD_START_MIN_DOCS }).run === true,
);
