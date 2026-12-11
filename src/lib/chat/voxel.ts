/**
 * scene3d 体素结构的纯函数层（方案 docs/02-3D与世界块/scene3d体素结构扩展方案.md §2.2）。
 *
 * 设计要点：**校验上限与展开逻辑都在这里，渲染层只消费输出**——
 * 这样全部行为可在 vitest 里断言，测试不碰 three（补偿"渲染器不可单测"）。
 *
 * 宽容策略（方案 §五.1，体素场景的第一美德）：
 *   - 行尾短缺 → 右侧视为空；层内多余字符（超过宽度上限）→ 忽略；
 *   - 不在图例里的字符 → 当空位忽略（AI 手滑画错一格不该毁掉整个场景）；
 *   - 只有结构级越界（层数超限 / 总方块数超限）才在 schema 层整体拒绝。
 *
 * 本模块对 blocks-schema 只有 **type-only** 依赖（运行时零依赖），所以
 * blocks-schema 可以安全地反向导入本模块的上限常量，不构成循环。
 */

import type { VoxelStructureT } from "./blocks-schema";
import { resolveScene3dColor } from "../theme/scene3d";

/** 层数上限（Y 方向）。 */
export const VOXEL_MAX_LAYERS = 24;
/** 单层字符串上限：24 行 × 24 字符 + 23 个换行 = 599，取整。 */
export const VOXEL_MAX_LAYER_CHARS = 600;
/** 行内有效宽度上限（超宽部分忽略——宽容策略）。 */
export const VOXEL_MAX_WIDTH = 24;
/** 全 payload 总方块数硬上限（移动端渲染 + 提示词体积双保险）。 */
export const VOXEL_MAX_TOTAL = 4096;

/** 图例键的合法字符：单个字母或数字。"." 是保留的空位记号，天然不在集合内。 */
/**
 * 图例键：**任意单个字符**，但 "." 与空白保留作空位。
 *
 * 曾经限制为字母数字，结果模型用 "#" 画墙（ASCII art 的通用习惯）整块
 * 校验失败、静默退回源码——约束比模型直觉严，就等于把最常见的正确写法
 * 判成错误。展开层本来就"图例里没有的字符当空位"（宽容策略），宽进严出
 * 才自洽。
 */
export const VOXEL_KEY_RE = /^[^\s.]$/;

/** 展开后的一个方块：网格坐标 + 方块中心的世界坐标 + 图例信息。 */
export interface VoxelCell {
  /** 网格坐标（体素格子的整数序号）：面剔除与 AO 的邻居查找用。 */
  grid: [number, number, number];
  /** 方块中心的世界坐标 = origin + (grid + 0.5) × cellSize。 */
  position: [number, number, number];
  /** 图例字符（ = 材料分组键）。 */
  char: string;
  /** 调色板名（来自 legend，交给 resolveScene3dColor 解析）。 */
  colorName: string;
}

/**
 * 把一层字符串拆成行：按 "\n" 分行，行内截到宽度上限。
 * 注意不用 String.prototype.split 之外的任何状态——每层独立、可并行。
 */
function layerRows(layer: string): string[] {
  return layer.split("\n").map((row) => row.slice(0, VOXEL_MAX_WIDTH));
}

/**
 * 把一个体素结构展开成方块列表。**纯函数、全宽容**：
 * 输入只要过了 schema（结构级上限），这里永远返回尽可能多的有效方块，
 * 不会抛错、不会返回"半途而废"的部分结构之外的东西。
 */
export function expandVoxelStructure(s: VoxelStructureT): VoxelCell[] {
  const cells: VoxelCell[] = [];
  const origin = s.origin ?? [0, 0, 0];
  const cellSize = s.cellSize ?? 0.5;

  s.layers.forEach((layer, y) => {
    layerRows(layer).forEach((row, z) => {
      for (let x = 0; x < row.length; x++) {
        const char = row[x]!;
        if (char === ".") continue;
        const colorName = s.legend[char];
        if (!colorName) continue; // 不在图例里的字符：当空位忽略（宽容）
        cells.push({
          grid: [x, y, z],
          position: [
            origin[0]! + (x + 0.5) * cellSize,
            origin[1]! + (y + 0.5) * cellSize,
            origin[2]! + (z + 0.5) * cellSize,
          ],
          char,
          colorName,
        });
      }
    });
  });

  return cells;
}

/** 数一个结构的实际方块数（宽容口径：与 expandVoxelStructure 同一规则）。 */
export function countVoxels(s: VoxelStructureT): number {
  return expandVoxelStructure(s).length;
}

/**
 * 体素结构的文字摘要：进 WebGL 降级卡、打印降级卡与检索间接可见的文字层。
 * names 只列去重后的中文名，别把图例表原样倒出来。
 */
export function voxelSummary(structures: VoxelStructureT[]): string {
  return structures
    .map((s) => {
      const count = countVoxels(s);
      const names = s.names
        ? [...new Set(Object.values(s.names))]
        : [];
      const namePart = names.length > 0 ? `：${names.join("、")}` : "";
      return `${s.name ?? "体素结构"}（${s.layers.length} 层 ${count} 块${namePart}）`;
    })
    .join("、");
}

// === 合并网格（P2：面剔除 + voxel AO，docs/02-3D与世界块/scene3d体素结构扩展方案.md §2）===

/**
 * AO 的明暗曲线：ao 等级 0（三面被围的死角）到 3（完全敞亮）。
 * 这是"体素场景看起来精致还是像廉价 Minecraft"的分水岭（方案 §2.3）。
 */
const AO_CURVE = [0.42, 0.62, 0.8, 1] as const;

/**
 * 六个面的定义。u/v 选成 u×v = +axis（0→(1,2)、1→(2,0)、2→(0,1)），
 * 这样 s=+1 的四边形按 (0,0)(1,0)(1,1)(0,1) 顺序就是外向绕向，
 * s=-1 反转三角形顺序即可——绕向正确性由构造保证，不靠运行时猜测。
 */
const FACE_DEFS = (
  [
    { axis: 0, u: 1, v: 2, sign: 1 },
    { axis: 0, u: 1, v: 2, sign: -1 },
    { axis: 1, u: 2, v: 0, sign: 1 },
    { axis: 1, u: 2, v: 0, sign: -1 },
    { axis: 2, u: 0, v: 1, sign: 1 },
    { axis: 2, u: 0, v: 1, sign: -1 },
  ] as const
);

/** 每个材料分组的合并网格数据：顶点/法线/顶点色（含 AO 烘焙）与索引。 */
export interface VoxelMeshData {
  positions: number[];
  normals: number[];
  /** 顶点色 = 图例色 × AO 明暗，0~1 浮点（three vertexColors 口径）。 */
  colors: number[];
  indices: number[];
  /** 该组的方块数（进点击追问文案）。 */
  blocks: number;
  /** 可见面数（每面 4 顶点 / 2 三角形），测试与调试用。 */
  faces: number;
}

function hexToRgb(hex: string): [number, number, number] {
  if (!/^#[0-9a-fA-F]{6}$/.test(hex)) return [0.5, 0.5, 0.5]; // 防御：坏色回落灰
  const n = parseInt(hex.slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

/**
 * 把一个体素结构变成**按图例字符分组**的合并网格数据。纯函数，不碰 three：
 *
 *   1. **面剔除**：与邻居（任意颜色，含不同图例字符）相贴的面不生成——
 *      三角形数从"方块数 × 12"降到"暴露面 × 2"，4096 块的实心结构只有
 *      外壳几百个面；
 *   2. **voxel AO**：每个顶点按"侧面两面 + 对角"三个邻居的占用情况取
 *      明暗等级，烘焙进顶点色；四边形对角线按 AO 和翻转（classic 0fps
 *      技巧），避免插值出难看的马鞍面。
 *
 * 渲染层把每组数据塞进一个 BufferGeometry + vertexColors 材质即成。
 */
export function buildVoxelGeometries(
  s: VoxelStructureT,
  fallbackIndex = 0,
  /** 用户块偏好的色板（hex），透传给 resolveScene3dColor 的回落分支。 */
  userPalette?: readonly string[],
): Map<string, VoxelMeshData> {
  const cells = expandVoxelStructure(s);
  const origin = s.origin ?? [0, 0, 0];
  const cellSize = s.cellSize ?? 0.5;

  // 占用表：跨图例字符共享——不同颜色的方块相贴同样不生成中间面
  const occupied = new Set(cells.map((c) => c.grid.join(",")));
  const acc = new Map<string, VoxelMeshData>();
  const groupOf = (char: string): VoxelMeshData => {
    let g = acc.get(char);
    if (!g) acc.set(char, (g = { positions: [], normals: [], colors: [], indices: [], blocks: 0, faces: 0 }));
    return g;
  };

  const baseRgb = new Map<string, [number, number, number]>();
  const rgbOf = (colorName: string): [number, number, number] => {
    let rgb = baseRgb.get(colorName);
    if (!rgb) {
      rgb = hexToRgb(resolveScene3dColor(colorName, fallbackIndex, userPalette));
      baseRgb.set(colorName, rgb);
    }
    return rgb;
  };

  for (const cell of cells) {
    const g = cell.grid;
    const rgb = rgbOf(cell.colorName);
    const group = groupOf(cell.char);
    group.blocks += 1;

    for (const face of FACE_DEFS) {
      // 法线方向与面基点（沿 axis 往外推一格）
      const n: [number, number, number] = [0, 0, 0];
      n[face.axis] = face.sign;
      const neighbor: [number, number, number] = [
        g[0] + n[0],
        g[1] + n[1],
        g[2] + n[2],
      ];
      if (occupied.has(neighbor.join(","))) continue; // 面剔除

      // 四个角：(cu, cv) ∈ {0,1}²，沿 axis 的偏移由 sign 决定
      const corners: Array<{ cu: 0 | 1; cv: 0 | 1; aoFactor: number }> = [];
      for (const [cu, cv] of [
        [0, 0],
        [1, 0],
        [1, 1],
        [0, 1],
      ] as const) {
        // AO：面外那层的"侧面两面 + 对角"邻居占用（classic 0fps 算法）
        const du = cu === 0 ? -1 : 1;
        const dv = cv === 0 ? -1 : 1;
        const side1: [number, number, number] = [...neighbor];
        side1[face.u] += du;
        const side2: [number, number, number] = [...neighbor];
        side2[face.v] += dv;
        const corner: [number, number, number] = [...neighbor];
        corner[face.u] += du;
        corner[face.v] += dv;
        const s1 = occupied.has(side1.join(",")) ? 1 : 0;
        const s2 = occupied.has(side2.join(",")) ? 1 : 0;
        const co = occupied.has(corner.join(",")) ? 1 : 0;
        const level = s1 && s2 ? 0 : 3 - (s1 + s2 + co);
        corners.push({ cu, cv, aoFactor: AO_CURVE[level]! });
      }

      // 顶点：网格角点 → 世界（origin + 网格角 × cellSize）
      const vertStart = group.positions.length / 3;
      for (const c of corners) {
        const off: [number, number, number] = [g[0], g[1], g[2]];
        off[face.axis] += face.sign > 0 ? 1 : 0;
        off[face.u] += c.cu;
        off[face.v] += c.cv;
        group.positions.push(
          origin[0]! + off[0] * cellSize,
          origin[1]! + off[1] * cellSize,
          origin[2]! + off[2] * cellSize,
        );
        group.normals.push(n[0], n[1], n[2]);
        group.colors.push(
          Math.min(1, rgb[0] * c.aoFactor),
          Math.min(1, rgb[1] * c.aoFactor),
          Math.min(1, rgb[2] * c.aoFactor),
        );
      }

      // 四边形对角线按 AO 和翻转（避免暗角插值出马鞍面）；
      // s=-1 时整体反转绕向，保持外向面。
      const [f0, f1, f2, f3] = corners.map((c) => c.aoFactor);
      const flip = f0! + f2! > f1! + f3!;
      if (face.sign > 0) {
        if (flip) group.indices.push(vertStart, vertStart + 1, vertStart + 3, vertStart + 1, vertStart + 2, vertStart + 3);
        else group.indices.push(vertStart, vertStart + 1, vertStart + 2, vertStart, vertStart + 2, vertStart + 3);
      } else {
        if (flip) group.indices.push(vertStart, vertStart + 3, vertStart + 1, vertStart + 1, vertStart + 3, vertStart + 2);
        else group.indices.push(vertStart, vertStart + 2, vertStart + 1, vertStart, vertStart + 3, vertStart + 2);
      }
      group.faces += 1;
    }
  }

  return acc;
}
