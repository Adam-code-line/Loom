/**
 * 画板场景的**纯函数层**（docs/02-3D与世界块/画板方案.md）。
 *
 * 刻意不 import React / next / @excalidraw：这一层在 node 环境也能直接跑回归，
 * 同时给"对话里的画板块"和"手动打开的画板浮层"共用同一套场景解析与草稿存取。
 */

/** Excalidraw 元素的最小描述：协议层只关心是否是对象、是否被删除。 */
export interface SceneElement {
  isDeleted?: boolean;
  [key: string]: unknown;
}

/**
 * 场景 JSON 字符串 → 元素数组；任何损坏都退化为空画板，不抛错（块协议哲学）。
 * 文档源码模式把 elements 写坏时，用户看到的是空画板而不是整页崩掉。
 */
export function parseWhiteboardElements(raw: string | undefined): SceneElement[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (el): el is SceneElement => typeof el === "object" && el !== null,
    );
  } catch {
    return [];
  }
}

/** 浮层画板草稿的本地存储键（画板方案 §4.5：关掉浮层不丢画到一半的图）。 */
export const WHITEBOARD_DRAFT_KEY = "loom:whiteboard-draft";

/** 读草稿；无 localStorage / 数据损坏时返回空场景。 */
export function loadWhiteboardDraft(): string {
  if (typeof window === "undefined") return "[]";
  try {
    const raw = window.localStorage.getItem(WHITEBOARD_DRAFT_KEY);
    if (!raw) return "[]";
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? raw : "[]";
  } catch {
    return "[]";
  }
}

/** 写草稿；存储不可用（隐私模式 / 配额满）时静默失败，画画不能因此中断。 */
export function saveWhiteboardDraft(json: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(WHITEBOARD_DRAFT_KEY, json);
  } catch {
    // noop：草稿是体验优化，不是事实源
  }
}

/** 清草稿（「发给 AI」成功后 / 「清空画布」）。 */
export function clearWhiteboardDraft(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WHITEBOARD_DRAFT_KEY);
  } catch {
    // noop
  }
}
