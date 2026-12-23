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

import type { TaskKind } from "@/lib/agent/types";

/**
 * 任务类型图标的唯一映射（任务对话分流 P1）：左栏任务会话、对话任务卡与工作台共用。
 *
 * 穷尽 `TaskKind`；未知历史 kind 用中性图标兜底（与状态降级同口径，不静默崩）。
 */
export const TASK_KIND_ICONS: Record<TaskKind, LucideIcon> = {
  inbox_triage: Inbox,
  lint_audit: Stethoscope,
  daily_brief: CalendarClock,
  wiki_compile: Library,
  wiki_organize: ListTree,
  custom: Sparkles,
};

export function taskKindIcon(kind: string | null | undefined): LucideIcon {
  return kind && kind in TASK_KIND_ICONS
    ? TASK_KIND_ICONS[kind as TaskKind]
    : ListTodo;
}
