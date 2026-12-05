import { useSyncExternalStore } from "react";

/**
 * 代码块阅读偏好（D4）：行号与自动换行。
 *
 * 为什么放全局而不是每块一个开关：同一份文档里代码块动辄十几个，逐块记忆
 * 没有意义；用户要的是"我这个人是喜欢换行/喜欢行号"的稳定偏好。偏好存
 * localStorage，并通过 `<html data-code-*>` 同时驱动三种渲染面：
 *   - 只读 CodeBlock（react-markdown）；
 *   - 编辑面 BlockNote codeBlock（行号是 ProseMirror widget，见 bn-code-lines）；
 *   - 对话流里的代码块（同一个 CodeBlock 组件）。
 *
 * 默认：行号开、换行关。行号是"读代码"的默认预期；换行会改变缩进观感，
 * 更适合用户主动打开。
 */

export interface CodeBlockPrefs {
  lineNumbers: boolean;
  wrap: boolean;
}

export const DEFAULT_CODE_BLOCK_PREFS: CodeBlockPrefs = {
  lineNumbers: true,
  wrap: false,
};

const STORAGE_KEY = "loom.code-block-prefs.v1";

let cached: CodeBlockPrefs | null = null;
const listeners = new Set<() => void>();

function readFromStorage(): CodeBlockPrefs {
  if (typeof window === "undefined") return DEFAULT_CODE_BLOCK_PREFS;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return DEFAULT_CODE_BLOCK_PREFS;
    const parsed = JSON.parse(raw) as Partial<CodeBlockPrefs> | null;
    return {
      lineNumbers: typeof parsed?.lineNumbers === "boolean" ? parsed.lineNumbers : DEFAULT_CODE_BLOCK_PREFS.lineNumbers,
      wrap: typeof parsed?.wrap === "boolean" ? parsed.wrap : DEFAULT_CODE_BLOCK_PREFS.wrap,
    };
  } catch {
    return DEFAULT_CODE_BLOCK_PREFS;
  }
}

/** 把偏好写到根元素：CSS 只认这两个属性，不认 React 状态。 */
function applyToDom(prefs: CodeBlockPrefs): void {
  if (typeof document === "undefined") return;
  document.documentElement.dataset.codeLineNumbers = prefs.lineNumbers ? "on" : "off";
  document.documentElement.dataset.codeWrap = prefs.wrap ? "on" : "off";
}

/** useSyncExternalStore 的快照：对象引用必须稳定，修改时才换新对象。 */
export function getCodeBlockPrefs(): CodeBlockPrefs {
  if (!cached) {
    cached = readFromStorage();
    applyToDom(cached);
  }
  return cached;
}

/** SSR 首帧用默认值，避免服务端不知道 localStorage 造成 hydration 不一致。 */
export function getServerCodeBlockPrefs(): CodeBlockPrefs {
  return DEFAULT_CODE_BLOCK_PREFS;
}

export function setCodeBlockPrefs(patch: Partial<CodeBlockPrefs>): void {
  const next = { ...getCodeBlockPrefs(), ...patch };
  cached = next;
  applyToDom(next);
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  } catch {
    // 隐私模式/配额满：本次会话内仍生效，只是不持久化。
  }
  for (const listener of listeners) listener();
}

export function subscribeCodeBlockPrefs(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window === "undefined") return () => listeners.delete(listener);

  // 跨标签页同步：另一页改了偏好，这一页的代码块也立刻跟着变。
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY) return;
    cached = readFromStorage();
    applyToDom(cached);
    for (const item of listeners) item();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

export function useCodeBlockPrefs(): CodeBlockPrefs {
  return useSyncExternalStore(
    subscribeCodeBlockPrefs,
    getCodeBlockPrefs,
    getServerCodeBlockPrefs,
  );
}
