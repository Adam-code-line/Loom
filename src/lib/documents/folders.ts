/**
 * 文档目录树（纯函数）。
 *
 * 为什么不放进 API 路由里：树形操作全是"算"出来的——父子关系、层深、
 * 能不能移动（禁止把目录挂到自己的子孙下）、删除会影响多少东西。
 * 这些判断放在纯函数里，才能被 `verify/folders.test.ts` 直接喂普通对象验证，
 * 不用起数据库；路由与 UI 都只是调它。
 *
 * 存储形态是扁平行（`id` / `parentId` / `order`），不是嵌套 JSON：
 * 数据库里加一层只多一行，而嵌套结构每次增删都要整体重写。
 */

export interface FolderRow {
  id: string;
  name: string;
  parentId: string | null;
  order: number;
}

export interface FolderNode extends FolderRow {
  children: FolderNode[];
  /** 顶层为 0。UI 用它缩进，服务端用它校验层深。 */
  depth: number;
}

/** 3 层够用（个人文档规模）：再深就得靠搜索，而不是靠目录。 */
export const MAX_FOLDER_DEPTH = 3;

/** 目录名上限：侧栏只有 200px，太长会全部变成省略号。 */
export const MAX_FOLDER_NAME = 40;

export function normalizeFolderName(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").slice(0, MAX_FOLDER_NAME);
}

/**
 * 扁平行 → 森林。
 *
 * 两个容错：父节点不存在的行**升为根**（而不是消失），
 * 环（A 的父是 B、B 的父是 A）里的节点也升为根。数据坏掉时
 * "看起来不对"比"东西不见了"容易排查得多。
 */
export function buildTree(rows: FolderRow[]): FolderNode[] {
  const nodes = new Map<string, FolderNode>();
  for (const row of rows) {
    nodes.set(row.id, { ...row, children: [], depth: 0 });
  }

  const roots: FolderNode[] = [];
  for (const row of rows) {
    const node = nodes.get(row.id);
    if (!node) continue;
    const parent = row.parentId ? nodes.get(row.parentId) : null;
    if (parent && parent.id !== node.id) parent.children.push(node);
    else roots.push(node);
  }

  const byOrder = (a: FolderNode, b: FolderNode) =>
    a.order - b.order || a.name.localeCompare(b.name, "zh");
  const seen = new Set<string>();

  const walk = (node: FolderNode, depth: number) => {
    if (seen.has(node.id)) return; // 环：第一次到达时已经挂上了
    seen.add(node.id);
    node.depth = depth;
    node.children.sort(byOrder);
    for (const child of node.children) walk(child, depth + 1);
  };

  roots.sort(byOrder);
  for (const root of roots) walk(root, 0);

  // 环里的节点从根走不到，单独提上来（它们互相是对方的祖先，只能各算一棵）。
  for (const row of rows) {
    const node = nodes.get(row.id);
    if (node && !seen.has(node.id)) {
      roots.push(node);
      walk(node, 0);
    }
  }

  return roots;
}

/**
 * 森林 → 显示顺序的扁平表（父在子前）。
 *
 * 必须带 `seen`：坏数据里的环（A 的父是 B、B 的父是 A）让 children 互为父子，
 * 裸递归会直接爆栈 —— 这一条是写测试时才发现的（`RangeError: Maximum call stack`）。
 */
export function flattenTree(nodes: FolderNode[]): FolderNode[] {
  const out: FolderNode[] = [];
  const seen = new Set<string>();
  const walk = (node: FolderNode) => {
    if (seen.has(node.id)) return;
    seen.add(node.id);
    out.push(node);
    for (const child of node.children) walk(child);
  };
  for (const node of nodes) walk(node);
  return out;
}

/** 自己 + 所有子孙的 id（用于"筛选含子目录"与删除影响面统计）。 */
export function descendantIds(rows: FolderRow[], id: string): string[] {
  const childrenOf = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const list = childrenOf.get(row.parentId) ?? [];
    list.push(row.id);
    childrenOf.set(row.parentId, list);
  }

  const out: string[] = [];
  const stack = [id];
  const seen = new Set<string>();
  while (stack.length > 0) {
    const current = stack.pop() as string;
    if (seen.has(current)) continue;
    seen.add(current);
    out.push(current);
    for (const child of childrenOf.get(current) ?? []) stack.push(child);
  }
  return out;
}

/** 子树高度（自己算一层）。用于"移动后会不会超过 3 层"。 */
export function subtreeHeight(rows: FolderRow[], id: string): number {
  const childrenOf = new Map<string, string[]>();
  for (const row of rows) {
    if (!row.parentId) continue;
    const list = childrenOf.get(row.parentId) ?? [];
    list.push(row.id);
    childrenOf.set(row.parentId, list);
  }

  const height = (nodeId: string, seen: Set<string>): number => {
    if (seen.has(nodeId)) return 1;
    seen.add(nodeId);
    const children = childrenOf.get(nodeId) ?? [];
    if (children.length === 0) return 1;
    return 1 + Math.max(...children.map((child) => height(child, new Set(seen))));
  };

  return height(id, new Set());
}

/** 从根到自己的路径（面包屑）。找不到返回空数组。 */
export function folderPath(rows: FolderRow[], id: string): FolderRow[] {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const out: FolderRow[] = [];
  const seen = new Set<string>();
  let current = byId.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    out.unshift(current);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return out;
}

/**
 * 能不能把 `id` 挂到 `parentId` 下（null = 移到根）。
 *
 * 三条拒绝理由：自己挂自己、挂到自己的子孙下（成环）、移动后超过 3 层。
 * 服务端必须自己判一次——UI 拦得住点击，拦不住直接发请求。
 */
export function canMoveFolder(
  rows: FolderRow[],
  id: string,
  parentId: string | null,
): { ok: true } | { ok: false; reason: string } {
  if (parentId === null) return { ok: true };

  if (parentId === id) return { ok: false, reason: "不能把文件夹挂到自己下面" };
  if (!rows.some((row) => row.id === parentId)) {
    return { ok: false, reason: "目标文件夹不存在" };
  }
  if (descendantIds(rows, id).includes(parentId)) {
    return { ok: false, reason: "不能把文件夹挂到自己的子文件夹下面" };
  }

  const parentDepth = folderPath(rows, parentId).length; // 父路径长度 = 新层深
  const height = subtreeHeight(rows, id);
  if (parentDepth - 1 + height > MAX_FOLDER_DEPTH) {
    return { ok: false, reason: `最多 ${MAX_FOLDER_DEPTH} 层，这次移动会超过` };
  }

  return { ok: true };
}

/** 同级下一个 order：比现有最大值大 1（不重排，留空隙也没关系）。 */
export function nextOrder(rows: FolderRow[], parentId: string | null): number {
  const siblings = rows.filter((row) => row.parentId === parentId);
  return siblings.reduce((max, row) => Math.max(max, row.order), -1) + 1;
}
