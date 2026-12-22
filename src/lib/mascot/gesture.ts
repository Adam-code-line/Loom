/**
 * 鲁姆（虚拟形象）的交互手势与位置纯函数。
 *
 * 所有阈值与判定集中在这里，方便 `verify/mascot.test.ts` 回归；组件只负责
 * 采样指针事件、调用这些纯函数。文档见
 * `docs/02-3D与世界块/虚拟形象交互与体验优化方案.md` §3.1/§3.2。
 */

/** 位移阈值（px）：按下到抬起小于它算点击/摸摸头，超过算拖拽。 */
export const CLICK_SLOP = 6;
/** 触屏长按呼出操作菜单的阈值（ms）。 */
export const LONG_PRESS_MS = 450;
/** 桌面双击判定窗口（ms）。 */
export const DOUBLE_CLICK_MS = 280;
/** 摸摸头冷却（ms）：避免连续点击刷屏。 */
export const TOUCH_COOLDOWN_MS = 400;
/** 心情气泡自动收起时长（ms）；悬停/聚焦时暂停。 */
export const BUBBLE_AUTO_HIDE_MS = 5000;
/** 拖拽/定位时与视口保持的安全边距（px）。 */
export const DRAG_EDGE = 8;
/** 松手时靠近视口边缘的吸附距离（px）。 */
export const SNAP_EDGE = 48;
/** 松手时靠近角落的吸附区域（距两边均 ≤ 它，px）。 */
export const SNAP_CORNER = 96;
/** 未记忆位置时 dock 默认的右/下边距（px）。 */
export const DEFAULT_INSET = 20;
/** 鼠标离开 dock 后延迟隐藏「⋯」入口（ms）：防止掠过边缘时菜单入口瞬间消失。 */
export const HOVER_HIDE_DELAY_MS = 140;
/** 拖动时随水平位移倾斜的最大角度（deg）。 */
export const DRAG_TILT_MAX = 6;

export interface MascotPoint {
  x: number;
  y: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export function isClickGesture(movedPx: number): boolean {
  return movedPx < CLICK_SLOP;
}

export function isDoubleClick(previousAt: number | null, now: number): boolean {
  return previousAt !== null && now >= previousAt && now - previousAt <= DOUBLE_CLICK_MS;
}

export function canPet(lastPetAt: number | null, now: number): boolean {
  return lastPetAt === null || now >= lastPetAt + TOUCH_COOLDOWN_MS;
}

/** 拖动跟手倾斜：水平拖动越快/越远，倾斜越明显，但不超过 ±6°。 */
export function dragTiltFor(deltaX: number): number {
  const raw = deltaX / 10;
  return Math.max(-DRAG_TILT_MAX, Math.min(DRAG_TILT_MAX, raw));
}

/** 把位置夹进视口安全区（视口比 dock 还小时至少保留左上安全边距）。 */
export function clampPosition(
  pos: MascotPoint,
  size: number,
  viewport: ViewportSize,
): MascotPoint {
  const maxX = Math.max(DRAG_EDGE, viewport.width - size - DRAG_EDGE);
  const maxY = Math.max(DRAG_EDGE, viewport.height - size - DRAG_EDGE);
  return {
    x: Math.min(Math.max(pos.x, DRAG_EDGE), maxX),
    y: Math.min(Math.max(pos.y, DRAG_EDGE), maxY),
  };
}

/**
 * 松手落位：
 * 1. 先夹进视口；
 * 2. 距任意两边均 ≤ SNAP_CORNER → 吸附最近角落；
 * 3. 否则距某条边 ≤ SNAP_EDGE → 沿该边对齐；
 * 4. 都不满足 → 保留用户自由位置。
 */
export function snapPosition(
  pos: MascotPoint,
  size: number,
  viewport: ViewportSize,
): MascotPoint {
  const clamped = clampPosition(pos, size, viewport);
  const left = clamped.x;
  const right = viewport.width - (clamped.x + size);
  const top = clamped.y;
  const bottom = viewport.height - (clamped.y + size);

  const nearLeft = left <= SNAP_CORNER;
  const nearRight = right <= SNAP_CORNER;
  const nearTop = top <= SNAP_CORNER;
  const nearBottom = bottom <= SNAP_CORNER;

  let x = clamped.x;
  let y = clamped.y;

  if ((nearLeft || nearRight) && (nearTop || nearBottom)) {
    if (nearLeft) x = DRAG_EDGE;
    else if (nearRight) x = Math.max(DRAG_EDGE, viewport.width - size - DRAG_EDGE);
    if (nearTop) y = DRAG_EDGE;
    else if (nearBottom) y = Math.max(DRAG_EDGE, viewport.height - size - DRAG_EDGE);
    return { x, y };
  }

  if (left <= SNAP_EDGE) x = DRAG_EDGE;
  else if (right <= SNAP_EDGE) x = Math.max(DRAG_EDGE, viewport.width - size - DRAG_EDGE);

  if (top <= SNAP_EDGE) y = DRAG_EDGE;
  else if (bottom <= SNAP_EDGE) y = Math.max(DRAG_EDGE, viewport.height - size - DRAG_EDGE);

  return { x, y };
}
