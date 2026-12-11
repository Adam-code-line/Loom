/**
 * 文档列表按天分组（docs/04-知识区与Wiki/知识视图布局优化方案.md §3.2）。
 *
 * 纯函数：输入任意带 `updatedAt` 的对象，按本地日界切成「今天 / 昨天 / 月日」，
 * 组内保持传入顺序（调用方已按想展示的维度排好），组按首条出现顺序排列。
 * 不做时区换算——与 `formatRelativeTime` 一样按运行环境本地时间读。
 */

export interface DocDayGroup<T> {
  /** 当天 0 点的时间戳，兼作 React key。 */
  key: number;
  label: string;
  docs: T[];
}

function startOfDay(ts: number): number {
  const date = new Date(ts);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

function dayLabel(dayStart: number, todayStart: number): string {
  if (dayStart === todayStart) return "今天";
  if (dayStart === todayStart - 86_400_000) return "昨天";
  const date = new Date(dayStart);
  const sameYear = date.getFullYear() === new Date(todayStart).getFullYear();
  return sameYear
    ? `${date.getMonth() + 1} 月 ${date.getDate()} 日`
    : `${date.getFullYear()} 年 ${date.getMonth() + 1} 月 ${date.getDate()} 日`;
}

export function groupDocsByDay<T extends { updatedAt: number }>(docs: T[]): DocDayGroup<T>[] {
  const todayStart = startOfDay(Date.now());
  const groups = new Map<number, DocDayGroup<T>>();
  for (const doc of docs) {
    const key = startOfDay(doc.updatedAt);
    const group = groups.get(key) ?? { key, label: dayLabel(key, todayStart), docs: [] };
    group.docs.push(doc);
    groups.set(key, group);
  }
  return [...groups.values()];
}
