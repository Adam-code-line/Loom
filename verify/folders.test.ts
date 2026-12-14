/**
 * 目录树的纯函数自检（不需要数据库）。
 *
 *   npx vitest run verify/folders.test.ts
 *
 * 覆盖的是"整理"这条路上最容易出错、又最不该靠手点验证的部分：
 *   1. 扁平行 → 森林：排序、层深、父节点缺失/成环时不丢节点
 *   2. 子孙集合与子树高度（删除影响面、移动后的层深都靠它）
 *   3. 移动的三种拒绝：挂自己、挂子孙、超过 3 层
 *   4. 面包屑与同级 order
 */
import { check } from "./_harness";
import {
  MAX_FOLDER_DEPTH,
  buildTree,
  canMoveFolder,
  descendantIds,
  flattenTree,
  folderPath,
  nextOrder,
  normalizeFolderName,
  subtreeHeight,
  type FolderRow,
} from "../src/lib/documents/folders";

const rows: FolderRow[] = [
  { id: "a", name: "产品", parentId: null, order: 0 },
  { id: "b", name: "技术", parentId: null, order: 1 },
  { id: "a1", name: "需求", parentId: "a", order: 1 },
  { id: "a2", name: "设计", parentId: "a", order: 0 },
  { id: "a2x", name: "配色", parentId: "a2", order: 0 },
];

const tree = buildTree(rows);
const flat = flattenTree(tree);

check("森林有两棵根", tree.length === 2, tree.map((node) => node.name).join(","));
check(
  "同级按 order 排（不是插入顺序）",
  tree[0].children.map((node) => node.name).join(",") === "设计,需求",
  tree[0].children.map((node) => node.name).join(","),
);
check(
  "层深按嵌套算：根 0 / 子 1 / 孙 2",
  flat.find((node) => node.id === "a2x")?.depth === 2,
  String(flat.find((node) => node.id === "a2x")?.depth),
);
check(
  "扁平表是父在前、子在后（渲染顺序）",
  flat.map((node) => node.id).join(",") === "a,a2,a2x,a1,b",
  flat.map((node) => node.id).join(","),
);

// 数据坏掉时"看起来不对"好过"东西不见了"：父节点缺失的行升为根。
const orphan = buildTree([
  { id: "x", name: "孤儿", parentId: "missing", order: 0 },
  { id: "y", name: "正常", parentId: null, order: 1 },
]);
check("父节点不存在的行升为根（不消失）", orphan.length === 2, String(orphan.length));

// 环：a→b→a。不能无限递归，也不能把节点丢掉。
const cyclic = buildTree([
  { id: "c1", name: "甲", parentId: "c2", order: 0 },
  { id: "c2", name: "乙", parentId: "c1", order: 0 },
]);
check(
  "成环的数据不递归死、节点仍能显示",
  flattenTree(cyclic).length === 2,
  String(flattenTree(cyclic).length),
);

check(
  "descendantIds 含自己",
  descendantIds(rows, "a").sort().join(",") === "a,a1,a2,a2x",
  descendantIds(rows, "a").join(","),
);
check("descendantIds 对叶子只返回自己", descendantIds(rows, "b").length === 1);
check("subtreeHeight：两层子树 = 2", subtreeHeight(rows, "a2") === 2, String(subtreeHeight(rows, "a2")));
check("subtreeHeight：叶子 = 1", subtreeHeight(rows, "a1") === 1, String(subtreeHeight(rows, "a1")));

check(
  "folderPath 返回从根到自己的路径",
  folderPath(rows, "a2x").map((row) => row.name).join("/") === "产品/设计/配色",
  folderPath(rows, "a2x").map((row) => row.name).join("/"),
);
check("folderPath 对不存在的 id 返回空数组", folderPath(rows, "nope").length === 0);

check("不能把目录挂到自己下面", !canMoveFolder(rows, "a", "a").ok);
check("不能把目录挂到自己的子孙下面", !canMoveFolder(rows, "a", "a2").ok);
check(
  "拒绝理由要能直接显示给用户",
  (() => {
    const result = canMoveFolder(rows, "a", "a2");
    return !result.ok && result.reason.includes("子文件夹");
  })(),
);
check("可以正常换父（兄弟之间）", canMoveFolder(rows, "a1", "b").ok);
check("可以移到根", canMoveFolder(rows, "a1", null).ok);
check("目标父目录不存在时拒绝", !canMoveFolder(rows, "a1", "ghost").ok);

// 深链条：把 3 层子树挂到第 2 层下会变 4 层 → 拒绝。
const deep: FolderRow[] = [
  { id: "d1", name: "一", parentId: null, order: 0 },
  { id: "d2", name: "二", parentId: "d1", order: 0 },
  { id: "d3", name: "三", parentId: "d2", order: 0 },
];
check(
  `超过 ${MAX_FOLDER_DEPTH} 层要拒绝`,
  !canMoveFolder(deep, "d1", "d3").ok,
  JSON.stringify(canMoveFolder(deep, "d1", "d3")),
);
check(
  "刚好到 3 层可以通过",
  canMoveFolder(
    [
      { id: "e1", name: "一", parentId: null, order: 0 },
      { id: "e2", name: "二", parentId: "e1", order: 0 },
      { id: "e3", name: "三", parentId: null, order: 0 },
    ],
    "e3",
    "e2",
  ).ok,
);

check(
  "nextOrder 取同级最大值 + 1",
  nextOrder(rows, "a") === 2,
  String(nextOrder(rows, "a")),
);
check("nextOrder 对空目录从 0 开始", nextOrder(rows, "b") === 0);
check(
  "目录名去首尾空格、折叠内部空白、截断到 40",
  normalizeFolderName("  季度   复盘                ").startsWith("季度 复盘"),
  normalizeFolderName("  季度   复盘                "),
);
check(
  "超长目录名被截断（侧栏放不下）",
  normalizeFolderName("很".repeat(60)).length === 40,
  String(normalizeFolderName("很".repeat(60)).length),
);
