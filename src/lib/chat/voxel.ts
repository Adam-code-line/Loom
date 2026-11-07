/**
 * scene3d 体素结构的纯函数层（方案 docs/scene3d体素结构扩展方案.md §2.2）。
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

/** 层数上限（Y 方向）。 */
export const VOXEL_MAX_LAYERS = 24;
/** 单层字符串上限：24 行 × 24 字符 + 23 个换行 = 599，取整。 */
export const VOXEL_MAX_LAYER_CHARS = 600;
/** 行内有效宽度上限（超宽部分忽略——宽容策略）。 */
export const VOXEL_MAX_WIDTH = 24;
/** 全 payload 总方块数硬上限（移动端渲染 + 提示词体积双保险）。 */
export const VOXEL_MAX_TOTAL = 4096;

/** 图例键的合法字符：单个字母或数字。"." 是保留的空位记号，天然不在集合内。 */
export const VOXEL_KEY_RE = /^[A-Za-z0-9]$/;

/** 展开后的一个方块：世界坐标（origin + 网格 × cellSize 已换算）与图例信息。 */
export interface VoxelCell {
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
          position: [
            origin[0]! + x * cellSize,
            origin[1]! + y * cellSize,
            origin[2]! + z * cellSize,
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
