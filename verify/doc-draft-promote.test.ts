import { readFileSync } from "node:fs";

import { check } from "./_harness";

/**
 * 草稿转正入口（docs/03-文档系统与协作/草稿转正与可发现性方案.md）。
 *
 * 三件事必须锁住：
 *   1. 转正只有一份客户端实现，且只走 `PATCH inbox:false` 那条写路径；
 *   2. 资料卡（xl 右栏 / 窄屏标题下）与「⋯」菜单共用同一份逻辑；
 *   3. 「草稿」是状态而不是类型，信息卡单独一行展示。
 */

const promote = readFileSync("src/components/docs/DocPromoteButton.tsx", "utf8");
check(
  "转正：只走 PATCH inbox:false（语义生成 / 双链 / 归属由 API 负责）",
  promote.includes('method: "PATCH"') && promote.includes("JSON.stringify({ inbox: false })"),
);
check("转正：失败有 toast，不静默", promote.includes("toast.error"));

const menu = readFileSync("src/components/docs/DocMoreMenu.tsx", "utf8");
check("菜单：复用 usePromoteDoc，不内联转正请求", menu.includes("usePromoteDoc"));
check("菜单：不再出现旧的移出草稿文案与内联补丁", !menu.includes("移出草稿") && !menu.includes("patch({ inbox: false })"));

const meta = readFileSync("src/components/docs/DocMetaCard.tsx", "utf8");
check("资料卡：单独展示草稿 / 已转正状态", meta.includes("状态") && meta.includes("已转正"));
check("资料卡：草稿态给出说明与转正按钮", meta.includes("草稿不进搜索") && meta.includes("DocPromoteButton"));
check("资料卡：转正按钮仅 owner 渲染", meta.includes("isOwner ? <DocPromoteButton"));

const page = readFileSync("src/app/docs/[id]/page.tsx", "utf8");
check(
  "文档页：把草稿与 owner 传给信息卡",
  page.includes("inbox={doc.inbox}") && page.includes("isOwner={isOwner}"),
);
check("文档页：草稿不再混进类型文案（类型只描述内容形态）", !page.includes("const kindLabel = doc.inbox"));
