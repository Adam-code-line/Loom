/**
 * 画板功能（docs/02-3D与世界块/画板方案.md）自检：纯逻辑 + 一段真实渲染链路，不需要 API Key。
 *
 *   npx vitest run verify/whiteboard.test.ts
 *
 * 覆盖四层：
 *   1. 块协议：whiteboard 围栏能被解析、坏 elements 走降级、schema 默认值；
 *   2. 工具：emit_whiteboard 已注册，产出的围栏一定能解析（服务端可靠性约定）；
 *   3. 图片通道：image-context 的清洗 / 视觉闸门 / 近期窗口策略；
 *   4. 存储：Message.attachments 的序列化与损坏容错。
 */
import { ensureExtensions } from "../src/lib/extensions/loader";
import { getTool } from "../src/lib/extensions/registry";
import { serializeBlockFence } from "../src/lib/chat/block-fence";
import { runTool } from "../src/lib/chat/tool-runner";
import { parseBlocks } from "../src/lib/chat/blocks-parser";
import { WhiteboardBlockSchema } from "../src/lib/chat/blocks-schema";
import {
  applyImageContext,
  sanitizeImages,
  IMAGE_KEEP_LAST_MESSAGES,
  MAX_IMAGES_PER_MESSAGE,
} from "../src/lib/chat/image-context";
import { estimateImageBytes } from "../src/lib/media/message-image";
import {
  parseAttachments,
  messageWriteData,
} from "../src/lib/db-mappers";
import {
  clearWhiteboardDraft,
  loadWhiteboardDraft,
  parseWhiteboardElements,
  saveWhiteboardDraft,
  WHITEBOARD_DRAFT_KEY,
} from "../src/lib/chat/whiteboard-scene";
import type { MessageImage } from "../src/lib/extensions/types";
import type { ChatMessage } from "../src/lib/chat/types";

import { check } from "./_harness";

ensureExtensions();

// ── 1. 块协议 ──────────────────────────────────────────────────
const fence = serializeBlockFence("whiteboard", {
  elements: "[]",
  invitation: "把登录页画出来吧",
});
const parsed = parseBlocks(fence);
check(
  "whiteboard 围栏解析成一个块（非降级）",
  parsed.length === 1 && parsed[0].kind === "whiteboard",
  parsed.map((b) => b.kind).join(","),
);
const wb = parsed[0] as Extract<(typeof parsed)[number], { kind: "whiteboard" }>;
check("invitation 原样保留", wb.invitation === "把登录页画出来吧");
check("elements 默认空数组", parseBlocks(serializeBlockFence("whiteboard", {})).length === 1);

// schema：elements 超长拒绝（提示词层教模型只给 "[]"，协议层兜住体量）
const tooBig = WhiteboardBlockSchema.safeParse({
  kind: "whiteboard",
  id: "w1",
  elements: "x".repeat(200_001),
});
check("elements 超过 200k 拒绝", !tooBig.success);

// 坏 elements 是渲染器的降级问题（空画板），协议层不拦合法 JSON：
const okJson = WhiteboardBlockSchema.safeParse({
  kind: "whiteboard",
  id: "w2",
  elements: "not-json-but-string",
});
check("elements 只要是有界字符串就过 schema", okJson.success);

// ── 2. 工具 ────────────────────────────────────────────────────
check("emit_whiteboard 已注册", getTool("emit_whiteboard") !== undefined);

async function main() {
  const result = await runTool({
    id: "c1",
    name: "emit_whiteboard",
    args: { invitation: "画一下你的想法" },
  });
  check("工具执行产出 whiteboard 块", "block" in result && result.block.kind === "whiteboard");
  if ("block" in result) {
    const refence = serializeBlockFence(result.block.kind, result.block.payload);
    const reparsed = parseBlocks(refence);
    check(
      "服务端产出的围栏一定能解析（可靠性约定）",
      reparsed.length === 1 && reparsed[0].kind === "whiteboard",
    );
  }
}
await main();

// ── 3. 图片通道（image-context）───────────────────────────────
function img(kb: number): MessageImage {
  // base64 长度 ≈ 字节数 * 4/3；拼一段近似大小的 data URL
  const bytes = Math.floor(kb * 1024 * 4 / 3);
  return { mimeType: "image/png", dataUrl: `data:image/png;base64,${"A".repeat(bytes)}` };
}

check(
  "estimateImageBytes 与 base64 换算一致",
  Math.abs(estimateImageBytes(img(100).dataUrl ?? "") - 100 * 1024) < 64,
);

const many: MessageImage[] = Array.from({ length: 6 }, () => img(10));
const capped = sanitizeImages(many);
check(
  `单条消息最多 ${MAX_IMAGES_PER_MESSAGE} 张`,
  capped.images.length === MAX_IMAGES_PER_MESSAGE && capped.dropped === 2,
);

const oversize = sanitizeImages([img(3000), img(10)]);
check("超过 2MB 的图被清洗掉", oversize.images.length === 1 && oversize.dropped === 1);

// 视觉闸门：不支持视觉 → 全部图片换成占位文本（协议态即可，applyImageContext 不看 id）
function msg(images?: MessageImage[]): ChatMessage {
  return { id: `m_${Math.random().toString(36).slice(2, 8)}`, role: "user", content: "看看这个", images, createdAt: 0 };
}

const noVision = applyImageContext([msg([img(10)])], { supportsVision: false });
check("无视觉模型：图片被移除", noVision[0].images === undefined);
check("无视觉模型：占位文本说明有图", noVision[0].content.includes("不支持图像输入"));
check("无视觉模型：原文保留", noVision[0].content.startsWith("看看这个"));

// 近期窗口：默认 6 条，窗口外的图换成占位。8 条消息、图在第 0/1（窗外）与第 7（窗内）条。
const six = IMAGE_KEEP_LAST_MESSAGES;
const history = Array.from({ length: six + 2 }, (_, i) =>
  msg(i < 2 || i === six + 1 ? [img(10)] : undefined),
);
const withVision = applyImageContext(history, { supportsVision: true });
check(
  "窗口外的图片被移除并留占位说明",
  withVision[0].images === undefined && withVision[0].content.includes("超出近期图片携带范围"),
);
check(
  "窗口内的图片原样保留",
  withVision[six + 1].images !== undefined && withVision[six + 1].content === "看看这个",
);

// ── 4. 存储（attachments 列）──────────────────────────────────
const image = { mimeType: "image/png", dataUrl: "data:image/png;base64,QUJD" };
const written = messageWriteData("c1", {
  id: "m1",
  role: "user",
  content: "看图",
  images: [image],
  createdAt: Date.now(),
} as ChatMessage);
check("messageWriteData 序列化 attachments", typeof written.attachments === "string");
const roundtrip = parseAttachments(written.attachments as string);
check("parseAttachments 还原图片", roundtrip?.[0]?.dataUrl === image.dataUrl);

check("parseAttachments：null → undefined", parseAttachments(null) === undefined);
check("parseAttachments：坏 JSON → undefined", parseAttachments("{oops") === undefined);
check("parseAttachments：非图元素 → undefined", parseAttachments(JSON.stringify([1, 2])) === undefined);
check(
  "parseAttachments：缺字段的对象被过滤",
  parseAttachments(JSON.stringify([{ mimeType: "image/png" }])) === undefined,
);

// ── 5. 画板场景纯函数层（块与浮层共用）───────────────────────
check("场景解析：合法数组", parseWhiteboardElements('[{"id":"r1"}]').length === 1);
check("场景解析：坏 JSON 退化成空画板", parseWhiteboardElements("oops").length === 0);
check("场景解析：非数组退化成空画板", parseWhiteboardElements('{"a":1}').length === 0);
check("场景解析：非对象元素被过滤", parseWhiteboardElements('[1,null,{"id":"r2"}]').length === 1);

// node 环境没有 window：草稿存取必须静默退化，不抛错。
check("无 localStorage 时 load 返回空场景", loadWhiteboardDraft() === "[]");
saveWhiteboardDraft("[]");
clearWhiteboardDraft();

// 用最小 localStorage 桩验证"存 → 读 → 清"的往返（浮层草稿不丢的依据）。
const store = new Map<string, string>();
const hadWindow = "window" in globalThis;
const originalWindow = (globalThis as Record<string, unknown>).window;
Object.defineProperty(globalThis, "window", {
  configurable: true,
  value: {
    localStorage: {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => store.set(k, v),
      removeItem: (k: string) => store.delete(k),
    },
  },
});
saveWhiteboardDraft('[{"id":"r1"}]');
check("草稿写入后能读回", loadWhiteboardDraft() === '[{"id":"r1"}]' && store.has(WHITEBOARD_DRAFT_KEY));
store.set(WHITEBOARD_DRAFT_KEY, "{oops");
check("草稿坏数据退化成空场景", loadWhiteboardDraft() === "[]");
store.set(WHITEBOARD_DRAFT_KEY, '{"not":"array"}');
check("草稿非数组退化成空场景", loadWhiteboardDraft() === "[]");
clearWhiteboardDraft();
check("清空草稿后回到空场景", loadWhiteboardDraft() === "[]" && store.size === 0);
if (hadWindow) {
  (globalThis as Record<string, unknown>).window = originalWindow;
} else {
  Reflect.deleteProperty(globalThis, "window");
}
