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

/** 归位弧线动画：距离自适应时长、蓄力/落地阶段、抬升高度、倾斜上限与落点涟漪。 */
export const RETURN_MIN_MS = 360;
export const RETURN_MAX_MS = 620;
export const RETURN_ANTICIPATION_MS = 80;
export const RETURN_LANDING_MS = 140;
export const RETURN_HOP_MIN_PX = 12;
export const RETURN_HOP_MAX_PX = 32;
export const RETURN_TILT_MAX_DEG = 8;
export const RETURN_RIPPLE_MS = 360;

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

/** 归位动画时长：距离越远越久，限制在 360~620ms。 */
export function returnDurationFor(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return RETURN_MIN_MS;
  return Math.round(
    Math.min(RETURN_MAX_MS, Math.max(RETURN_MIN_MS, RETURN_MIN_MS + distance * 0.28)),
  );
}

/** 归位弧线抬升高度：距离越远跳得略高，12~32px。 */
export function returnHopFor(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return RETURN_HOP_MIN_PX;
  return Math.min(RETURN_HOP_MAX_PX, Math.max(RETURN_HOP_MIN_PX, distance * 0.08));
}

/** 归位飞行倾斜：朝目标横向方向倾，最大 ±8°（带符号）。 */
export function returnTiltFor(dx: number): number {
  if (!Number.isFinite(dx) || dx === 0) return 0;
  const dir = Math.max(-1, Math.min(1, dx / 240));
  return dir * RETURN_TILT_MAX_DEG;
}

export interface ReturnMotionParams {
  from: MascotPoint;
  to: MascotPoint;
  durationMs: number;
  hopPx: number;
  /** 带符号的倾斜角（deg）。 */
  tiltDeg: number;
}

export interface ReturnFrame {
  x: number;
  y: number;
  translateY: number;
  rotate: number;
  scaleX: number;
  scaleY: number;
}

/**
 * 归位三阶段逐帧计算（纯函数）：
 * 1. 蓄力（0~80ms）：原地轻微压扁；
 * 2. 跃迁：easeOutCubic 位移 + 正弦拱形抬升/倾斜/微放大；
 * 3. 落地：阻尼压缩回弹到原尺寸。
 */
export function resolveReturnFrame(elapsedMs: number, params: ReturnMotionParams): ReturnFrame {
  const duration = Math.max(
    params.durationMs,
    RETURN_ANTICIPATION_MS + RETURN_LANDING_MS + 1,
  );
  const t = Math.max(0, Math.min(duration, elapsedMs));
  const flightMs = Math.max(1, duration - RETURN_ANTICIPATION_MS - RETURN_LANDING_MS);

  if (t < RETURN_ANTICIPATION_MS) {
    const p = t / RETURN_ANTICIPATION_MS;
    const s = p * p * (3 - 2 * p);
    return {
      x: params.from.x,
      y: params.from.y,
      translateY: 0,
      rotate: 0,
      scaleX: 1 + 0.03 * s,
      scaleY: 1 - 0.08 * s,
    };
  }

  if (t <= RETURN_ANTICIPATION_MS + flightMs) {
    const raw = (t - RETURN_ANTICIPATION_MS) / flightMs;
    const eased = 1 - Math.pow(1 - raw, 3);
    const arc = Math.sin(Math.PI * raw);
    // 起跳前 25% 内把蓄力压扁平滑释放掉，避免与蓄力阶段衔接处跳变。
    const relax = Math.max(0, 1 - raw / 0.25);
    const flightScale = 1 + 0.02 * arc;
    return {
      x: params.from.x + (params.to.x - params.from.x) * eased,
      y: params.from.y + (params.to.y - params.from.y) * eased,
      translateY: -params.hopPx * arc,
      rotate: params.tiltDeg * arc,
      scaleX: flightScale * (1 + 0.03 * relax),
      scaleY: flightScale * (1 - 0.08 * relax),
    };
  }

  const p = Math.max(0, Math.min(1, (t - (duration - RETURN_LANDING_MS)) / RETURN_LANDING_MS));
  // 落地：从飞行末态 scale=1 平滑进入压缩，再带一次轻微回弹回到 1。
  const osc = Math.sin(p * Math.PI * 2);
  const scaleY = 1 - 0.1 * osc * (1 - p);
  const scaleX = 1 + (1 - scaleY) * 0.6;
  return {
    x: params.to.x,
    y: params.to.y,
    translateY: 0,
    rotate: 0,
    scaleX,
    scaleY,
  };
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
