/**
 * 块编辑 / 追问面板的并排布局守卫（2026-12-25 用户反馈）。
 *
 * 症状：在 2xl 屏上打开某一块的「编辑」面板后，正文左半截被裁掉、面板右半截
 * 也被裁掉（表单只剩左半边，字段标签被切）。
 *
 * 根因：并排布局（气泡左移 + 面板 `left-full`）由**视口断点** `2xl:` 决定，
 * 而实际可用宽度是聊天区（`<main>`）的实测宽度——侧栏展开时只有 ~1340px，
 * 两栏（2×768 + 间距）需要 ≥ 1560px；同时气泡左移用了固定 `-42%`，比
 * 对称几何（列宽/2 + 间距/2）多移了一截，两侧必然出界，被
 * `overflow-x: clip` 裁掉。
 *
 * 契约：并排与否只看 `canPlaceAsideBeside(实测宽度)`；放不下就退回覆盖式
 * 浮层，气泡不挂 `.block-aside`（也就不会左移）。
 */
import { readFileSync } from "node:fs";

import { check } from "./_harness";
import {
  ASIDE_GAP,
  CHAT_CONTENT_MAX_WIDTH,
  CHAT_MAIN_PADDING_X,
  canPlaceAsideBeside,
} from "../src/lib/chat/aside-layout";

const read = (p: string) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

/** 刚好放得下的聊天区 clientWidth：2×列宽 + 间距 + 左右内边距。 */
const EXACT_FIT =
  CHAT_CONTENT_MAX_WIDTH * 2 + ASIDE_GAP + CHAT_MAIN_PADDING_X;

check("刚好放得下时允许并排", canPlaceAsideBeside(EXACT_FIT) === true);
check(
  "差 1px 就不并排（宁可覆盖式，也不裁半截）",
  canPlaceAsideBeside(EXACT_FIT - 1) === false,
);
check(
  "侧栏展开的常见聊天区宽度（~1340）不并排",
  canPlaceAsideBeside(1340) === false,
);
check("窄视口不并排", canPlaceAsideBeside(600) === false);
check("没有宽度（首帧未测量）不并排", canPlaceAsideBeside(0) === false);

const chatBlock = read("src/components/chat/ChatBlock.tsx");
const messageBubble = read("src/components/chat/MessageBubble.tsx");
const chatPanel = read("src/components/chat/ChatPanel.tsx");

check(
  "ChatBlock 的并排分支不再由视口断点（2xl:）决定",
  !chatBlock.includes("2xl:left-full") && chatBlock.includes("ctx.asideRoom"),
);
check(
  "MessageBubble 的并排分支同样按实测宽度决定",
  !messageBubble.includes("2xl:-translate-x-[42%]") &&
    messageBubble.includes("ctx.asideRoom"),
);
check(
  "气泡左移量与面板几何配套（半个列宽 + 半个间距，对称）",
  messageBubble.includes("translate-x-[calc(-50%_-_0.75rem)]"),
);
check(
  "聊天区宽度由滚动容器实测，并只在这里判定并排",
  chatPanel.includes("canPlaceAsideBeside(el.clientWidth)"),
);
