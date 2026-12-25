"use client";

import { createContext, useContext } from "react";

import type { MessageImage } from "@/lib/extensions/types";

/**
 * 块渲染上下文：让"块"能和用户、和对话双向通信。
 *
 * 在此之前，块是**单向**的：AI 输出 → 解析 → 渲染 → 结束。
 * 用户在块上做的任何事（点某个数据点、改一个字段）都没有通路回到模型，
 * 所以只能叫"富渲染"，谈不上"富交互"。
 *
 * 这个 context 就是那条回路的第一个接口：块可以"以用户身份"发起新一轮对话。
 * 后续（任务 2）会在这里加 `patch(payload)` —— 就地改块的属性并回写到消息原文。
 *
 * 为什么用 React Context 而不是给 `BlockSpec.render` 加第二个参数：
 *   - 不用给所有调用点（ComponentBlock / 各渲染器）再加参数，
 *     也不用给第三方扩展作者增加负担；
 *   - 更重要的：**它天然处理了"降级"**。分享页是独立渲染树、
 *     文档页拿不到对话上下文，这些地方读到的是默认值，
 *     块自动退化成纯展示——正是我们想要的行为。显式传参反而要在每个
 *     调用点判断"这里该传什么"。
 */
export interface BlockContextValue {
  /**
   * 发起一轮追问：把拟好的话填进输入框当**草稿**，由用户确认后手动发送。
   *
   * 典型用法：点击图表里某个数据点 → `ask("「Q2」这一项展开讲讲")`。
   * 于是"看不懂这个数"变成一次点击 + 一次确认——替用户拟话，但发送权
   * 仍在用户手里（可以改字、可以取消，也不会误触打断正在进行的生成）。
   *
   * `images`：随草稿附带的图片（画板「发给 AI」把画布快照 PNG 走这里，
   * docs/02-3D与世界块/画板方案.md §4.2）。图片同样进草稿等确认，用户可以撤掉再发。
   */
  ask: (prompt: string, images?: MessageImage[]) => void;

  /**
   * 当前是否允许发起（生成中不允许：会打断正在进行的回答）。
   * 渲染器据此决定要不要给可点样式，避免出现"能点但点了没反应"。
   */
  canAsk: boolean;

  /**
   * 从面板里**直接发送**一轮追问（气泡旁的追问面板 / 块工具条的「追问」）。
   *
   * 与 `ask` 的分工：ask 是"替用户把话拟好塞进输入框"，适合一次点击的
   * 微追问（点图表数据点）；sendFollowUp 是"用户在面板里自己把话写完"，
   * 面板本身就是确认环节，点发送即发——用户不必再把引用复制去输入栏。
   *
   * **可选**：只有对话流实现它。文档页 / 分享页 / 工作台预览不传，
   * 消费方读到 undefined 就不渲染追问入口（自然降级，无需逐处判断）。
   */
  sendFollowUp?: (prompt: string) => void;

  /**
   * 就地改一个块的属性：写回消息原文（见 lib/chat/block-patch.ts）。
   *
   * 传的是块 id（`blk_chart_<offset>`），而不是块对象——渲染器拿到的块
   * 是解析产物，改它没用；真正要改的是消息里那段围栏原文。
   */
  patch: (blockId: string, props: Record<string, unknown>) => void;

  /** 当前环境是否支持就地编辑（对话里为 true，预览 / 分享页为 false）。 */
  canPatch: boolean;

  /**
   * 这条内容是否还在生成中。
   *
   * 只用于渲染降级：markdown 在流式期间把"已完成段 + 正在写的尾段"分开处理
   * （尾段不解析，每帧只改文本节点）。预览 / 分享页看到的是定稿内容，
   * 恒为 false——它们没有"还在长"这回事。
   */
  streaming: boolean;

  /**
   * 渲染环境（世界块方案 §四）：会话层的读写与跨房间传送按它划界。
   *
   *   - "chat"     对话流：完整体验（可传送、可跨文档、会话落 localStorage）；
   *   - "document" 文档页：同一份 content 里的房间互连，跨文档门只跳站内路由；
   *   - "shared"   分享页 / 预览 / SSR（含缺省）：**不建立会话**——快照要给
   *     所有人同一初始态，这是既有约定，世界块不例外；门渲染成装饰。
   *
   * 缺省按 "shared" 处理：所有既有 Provider 调用点不传也自动安全。
   */
  surface?: "chat" | "document" | "shared";

  /**
   * 聊天区实测宽度是否够「气泡 + 等宽面板」并排（判据见 lib/chat/aside-layout.ts）。
   *
   * 不够时块编辑 / 追问面板回退成覆盖式浮层，气泡也不左移——否则正文左半截
   * 会被 `overflow-x: clip` 裁掉、面板右半边同样被裁（2026-12-25 用户反馈）。
   * 缺省 false：文档页 / 分享页 / 预览没有并排这回事。
   */
  asideRoom?: boolean;

  /**
   * 块所在的对话消息 id（工件退役 §7.1，期⑤）。
   *
   * 块级「存为文档」要用它定位服务端的源消息（块的原始围栏按
   * messageId#blockId 去重进会话草稿）。对话流由 MessageBlockContext
   * 绑定；文档页 / 预览 / 分享页不传——没有源消息，块级存文档按钮
   * 自然不渲染（与 sendFollowUp 同款降级）。
   */
  messageId?: string;
}

/** 默认上下文：什么都做不了。用于工作台预览 / 分享页 / SSR。 */
const INERT: BlockContextValue = {
  ask: () => {},
  canAsk: false,
  patch: () => {},
  canPatch: false,
  streaming: false,
  surface: "shared",
  asideRoom: false,
};

const BlockContext = createContext<BlockContextValue>(INERT);

export function BlockContextProvider({
  value,
  children,
}: {
  value: BlockContextValue;
  children: React.ReactNode;
}) {
  return <BlockContext.Provider value={value}>{children}</BlockContext.Provider>;
}

/** 渲染器取当前块的交互上下文。取不到时返回惰性默认值（纯展示）。 */
export function useBlockContext(): BlockContextValue {
  return useContext(BlockContext);
}
