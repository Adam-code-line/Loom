/**
 * 后台任务结果化（第 4 步）：任务完成时不只给技术摘要，而是给"产出了什么 + 去哪看"。
 */
import { check } from "./_harness";

import { describeTaskResult, taskHasNoOutput } from "../src/lib/agent/results";

check(
  "已完成且有落库产出：主行动直接打开文档",
  (() => {
    const r = describeTaskResult({
      kind: "lint_audit",
      status: "done",
      taskId: "t1",
      pendingProposals: 0,
      deliverableDocId: "doc1",
    });
    return r?.href === "/docs/doc1" && r?.cta === "查看报告";
  })(),
  "体检报告落库后应能一键打开",
);

check(
  "待签收且无落库产出：主行动去签收",
  (() => {
    const r = describeTaskResult({
      kind: "wiki_compile",
      status: "awaiting_review",
      taskId: "t2",
      pendingProposals: 2,
      deliverableDocId: null,
    });
    return r?.href === "/tasks/t2#review" && r?.cta === "去签收";
  })(),
  "还没签收的产出不能只让人看一句话",
);

check(
  "已完成但无产出、无待签收：如实标注「无产出」并退到任务详情（M14）",
  (() => {
    const r = describeTaskResult({
      kind: "inbox_triage",
      status: "done",
      taskId: "t3",
      pendingProposals: 0,
      deliverableDocId: null,
    });
    return (
      r?.href === "/tasks/t3" &&
      r?.cta === "查看详情" &&
      r?.text === "已完成 · 无产出"
    );
  })(),
  "没有文档产出时不能复述「XX 已完成」冒充成功",
);

check(
  "无产出判定：只有 done + 零提案 + 无落库产出才算（M14）",
  taskHasNoOutput({ status: "done", pendingProposals: 0, deliverableDocId: null }) &&
    !taskHasNoOutput({ status: "awaiting_review", pendingProposals: 0, deliverableDocId: null }) &&
    !taskHasNoOutput({ status: "done", pendingProposals: 2, deliverableDocId: null }) &&
    !taskHasNoOutput({ status: "done", pendingProposals: 0, deliverableDocId: "d1" }),
  "待签收 / 有提案 / 有产出都不算无产出",
);

check(
  "运行中 / 失败不产出结果视图",
  describeTaskResult({
    kind: "daily_brief",
    status: "running",
    taskId: "t4",
    pendingProposals: 0,
    deliverableDocId: null,
  }) === null &&
    describeTaskResult({
      kind: "daily_brief",
      status: "failed",
      taskId: "t4",
      pendingProposals: 0,
      deliverableDocId: null,
    }) === null,
  "运行中沿用状态、失败沿用错误信息，不硬凑结果文案",
);

check(
  "不同类型用各自的产品语言",
  (() => {
    const brief = describeTaskResult({
      kind: "daily_brief",
      status: "done",
      taskId: "t5",
      pendingProposals: 0,
      deliverableDocId: "d5",
    });
    const compile = describeTaskResult({
      kind: "wiki_compile",
      status: "done",
      taskId: "t6",
      pendingProposals: 0,
      deliverableDocId: "d6",
    });
    return brief?.cta === "阅读简报" && compile?.cta === "查看主题页";
  })(),
  "简报 / 主题页 / 报告的主行动文案要区分开",
);
