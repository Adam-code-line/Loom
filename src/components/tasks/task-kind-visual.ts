import {
  CalendarClock,
  Inbox,
  Library,
  ListTodo,
  ListTree,
  Sparkles,
  Stethoscope,
  type LucideIcon,
} from "lucide-react";

import {
  TASK_DEFINITIONS,
  TASK_KINDS,
  type TaskIconKey,
  type TaskKind,
} from "@/lib/agent/definitions";

/**
 * 任务类型图标的唯一映射（任务对话分流 P1）：左栏任务会话、对话任务卡与工作台共用。
 *
 * 记录/定义层只存 `TaskDefinition.iconKey`；组件层把 key 映射到 LucideIcon，
 * 新增 kind 只要在定义里给一个新 key 或复用既有 key，不必改组件表。
 * 穷尽 `TaskKind`；未知历史 kind 用中性图标兜底（与状态降级同口径，不静默崩）。
 */
const ICONS: Record<TaskIconKey, LucideIcon> = {
  inbox: Inbox,
  lint: Stethoscope,
  brief: CalendarClock,
  compile: Library,
  organize: ListTree,
  custom: Sparkles,
};

export const TASK_KIND_ICONS: Record<TaskKind, LucideIcon> = Object.fromEntries(
  TASK_KINDS.map((kind) => [kind, ICONS[TASK_DEFINITIONS[kind].iconKey]]),
) as Record<TaskKind, LucideIcon>;

export function taskKindIcon(kind: string | null | undefined): LucideIcon {
  return kind && kind in TASK_KIND_ICONS
    ? TASK_KIND_ICONS[kind as TaskKind]
    : ListTodo;
}
