/**
 * 输入框草稿注入总线：让对话页里**不在 ChatStream 子树**的组件
 * （文档侧栏、未来的工具面板……）也能往输入框塞草稿。
 *
 * 为什么不做成 props：InputBar 的 `draft` 通道由 ChatStream 的 askDraft
 * state 驱动，而文档侧栏挂在 `/c` layout 的 ChatWorkspace 里（ChatStream 的
 * 祖先层），从侧栏到输入框要跨层往下传；且 ChatStream 带 key 重挂，
 * 挂在它上面的中转 state 会在切换对话时丢。
 *
 * 这里用模块级订阅（先例：mascot/store 的手写单例）：
 * - 事件是**瞬时草稿**，不持久化、不重放，丢了就是用户没点；
 * - nonce 递增：同一段草稿连点两次也要各注入一次。
 */

import type { ChatDocRef } from "./doc-refs";

/**
 * 从右栏「图片」Tab 引入一张库内图片。
 *
 * 只带附件 id 与展示信息，**不带 dataUrl**：注入是瞬时事件，图片本体由
 * InputBar 收到后回源 `/api/attachments/<id>` 拉取并压缩（权限走同一出口）。
 * 带来源文档时默认附带一条 `reference` 引用（可手动摘除），让 AI 知道图从哪来。
 */
export interface ImageAttachRef {
  attachmentId: string;
  /** 原始文件名（待发送区的名称与 alt）。 */
  name: string;
  mimeType: string;
  docId?: string;
  docTitle?: string;
  /** P2：图片描述（附带进消息，模型无视觉时兜底）。 */
  caption?: string;
}

export interface InputInject {
  /** 要注入的草稿文本（注入端决定追加还是覆盖语义）；只挂文档时为空串。 */
  text: string;
  /** 要追加到待发送区的文档引用（整篇带入 / 引用检索）。 */
  docRef?: ChatDocRef;
  /** 要引入到待发送区的库内图片（图片画廊 / 对话右栏「图片」Tab）。 */
  imageRef?: ImageAttachRef;
  /** 单调递增：区分两次内容相同的注入。 */
  nonce: number;
}

type Listener = (inject: InputInject) => void;

const listeners = new Set<Listener>();

let nonce = 0;

/** 发一条输入框草稿注入。InputBar 在挂载期间订阅并消费。 */
export function emitInputInject(text: string): void {
  nonce += 1;
  const inject: InputInject = { text, nonce };
  for (const listener of listeners) listener(inject);
}

/** 从右栏 / 选择器挂一篇文档到待发送区（不自动发送，等用户补问题或直接发）。 */
export function emitDocRefAttach(docRef: ChatDocRef): void {
  nonce += 1;
  const inject: InputInject = { text: "", docRef, nonce };
  for (const listener of listeners) listener(inject);
}

/** 从右栏「图片」Tab / 画廊把一张库内图片引入待发送区（不自动发送）。 */
export function emitImageAttach(imageRef: ImageAttachRef): void {
  nonce += 1;
  const inject: InputInject = { text: "", imageRef, nonce };
  for (const listener of listeners) listener(inject);
}

/** 订阅注入事件；返回退订函数（InputBar 的 useEffect cleanup）。 */
export function subscribeInputInject(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 把一段文本插进输入框当前的值里（按光标位置），返回新值与新光标位置。
 *
 * 纯函数抽出是为了可测：拖放（drop 进 textarea）与注入（总线事件）两条
 * 通道都走它，插入语义只写一份。插入文本不带换行时若贴着非空行，
 * 用空行隔开——原文与插进来的内容不该挤成一行。
 */
export function insertTextInto(
  value: string,
  insertion: string,
  caret: number,
): { value: string; caret: number } {
  const before = value.slice(0, caret);
  const after = value.slice(caret);
  // 与前后内容之间保持分隔：空串不补；单换行补一个换行；正文贴着正文补空行。
  const sep = (edge: string, at: "start" | "end") => {
    if (!edge || !insertion) return "";
    const touched = at === "start" ? edge.endsWith("\n") : edge.startsWith("\n");
    if (!touched) return "\n\n";
    return /\n\s*\n/.test(at === "start" ? edge.slice(-2) : edge.slice(0, 2))
      ? ""
      : "\n";
  };
  const sepBefore = sep(before, "start");
  const sepAfter = sep(after, "end");
  const next = `${before}${sepBefore}${insertion}${sepAfter}${after}`;
  return {
    value: next,
    caret: before.length + sepBefore.length + insertion.length,
  };
}


