/**
 * 消息图片外置的守卫（图片存储与加载策略方案 §3.3 / P1）：
 *
 * 1. 形状归一：兼容旧 `dataUrl` 与新 `attachmentId`，两者都有时只留引用；
 * 2. 渲染 URL：附件引用走鉴权出口，历史数据回退 data URL；
 * 3. 定稿：正文优先写附件 URL（不再搬 base64）；
 * 4. 代码位置：落库外置发生在消息同步路由、请求还原发生在 `/api/chat` 入口，
 *    客户端组件不再直接读 `img.dataUrl`。
 *
 * 跑法：npx vitest run verify/message-image-shape.test.ts
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import { inlineImageLines } from "../src/lib/documents/images";
import {
  messageImageBytes,
  messageImageKey,
  messageImageSrc,
  normalizeMessageImages,
} from "../src/lib/media/message-image";
import { CACHE_BUSTER } from "../src/lib/query-client";

import { check } from "./_harness";

async function readSource(relative: string): Promise<string> {
  return readFile(path.join(process.cwd(), relative), "utf8");
}

const DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

async function main() {
  // ── 1. 归一 ────────────────────────────────────────────────
  const normalized = normalizeMessageImages([
    { mimeType: "image/png", dataUrl: DATA_URL },
    { mimeType: "image/jpeg", attachmentId: "att-1", width: 640, height: 480 },
    { mimeType: "image/webp", attachmentId: "att-2", dataUrl: DATA_URL, caption: " 架构图 " },
    { mimeType: "image/png" },
    null,
    "not-an-object",
  ]);
  check(
    "归一：保留两种形态，丢掉空项，两者都有时只留附件引用",
    normalized.length === 3 &&
      normalized[0].dataUrl === DATA_URL &&
      normalized[1].attachmentId === "att-1" &&
      normalized[1].width === 640 &&
      normalized[2].attachmentId === "att-2" &&
      normalized[2].dataUrl === undefined &&
      normalized[2].caption === " 架构图 ",
    JSON.stringify(normalized.map((image) => Object.keys(image))),
  );
  check(
    "归一：非白名单 dataUrl（含 svg）不算图",
    normalizeMessageImages([{ mimeType: "image/svg+xml", dataUrl: "data:image/svg+xml;base64,AA" }])
      .length === 0,
    "",
  );
  check("归一：非数组输入返回空数组", normalizeMessageImages("x").length === 0, "");

  // ── 2. 渲染 URL / key / 字节估算 ─────────────────────────────
  check(
    "附件引用走唯一鉴权出口，历史数据回退 dataUrl",
    messageImageSrc({ mimeType: "image/png", attachmentId: "att-1" }) ===
      "/api/attachments/att-1" &&
      messageImageSrc({ mimeType: "image/png", dataUrl: DATA_URL }) === DATA_URL,
    messageImageSrc({ mimeType: "image/png", attachmentId: "att-1" }),
  );
  check(
    "列表 key 稳定且不把整段 base64 塞进去",
    messageImageKey({ mimeType: "image/png", attachmentId: "att-1" }, 0) === "att-1" &&
      messageImageKey({ mimeType: "image/png", dataUrl: DATA_URL }, 2).startsWith("2:"),
    "",
  );
  check(
    "字节估算：引用形态按 0 算",
    messageImageBytes({ mimeType: "image/png", attachmentId: "att-1" }) === 0 &&
      messageImageBytes({ mimeType: "image/png", dataUrl: DATA_URL }) > 0,
    "",
  );

  // ── 3. 定稿：优先写附件 URL ─────────────────────────────────
  const lines = inlineImageLines([
    { mimeType: "image/png", attachmentId: "att-1" },
    { mimeType: "image/png", dataUrl: DATA_URL },
  ]);
  check(
    "定稿正文优先写附件 URL，历史 dataUrl 走回退；编号连续",
    lines[0] === "![用户附图 1](/api/attachments/att-1)" &&
      lines[1]?.startsWith("![用户附图 2](data:image/png;base64,"),
    lines.join(" | ").slice(0, 120),
  );

  // ── 4. 代码位置：落库外置 / 请求还原 / 客户端不再读 dataUrl ────
  const messagesRoute = await readSource("src/app/api/conversations/[id]/messages/route.ts");
  check(
    "消息同步路由在写库前外置图片",
    messagesRoute.includes("persistMessageImages(") &&
      messagesRoute.includes("existing?.attachments"),
    "",
  );

  const chatRoute = await readSource("src/app/api/chat/route.ts");
  check(
    "chat 入口在图片体积闸门之前还原附件引用",
    chatRoute.indexOf("resolveChatMessageImages(") > 0 &&
      chatRoute.indexOf("resolveChatMessageImages(") < chatRoute.indexOf("const hasImages"),
    "",
  );

  const bubble = await readSource("src/components/chat/MessageBubble.tsx");
  const inputBar = await readSource("src/components/chat/InputBar.tsx");
  check(
    "客户端渲染统一走 messageImageSrc（不再直接读 img.dataUrl）",
    bubble.includes("messageImageSrc(") &&
      inputBar.includes("messageImageSrc(") &&
      !bubble.includes("img.dataUrl") &&
      !inputBar.includes("img.dataUrl"),
    "",
  );

  const shared = await readSource("src/lib/media/message-image.ts");
  check(
    "message-image 客户端安全（无 prisma / node 内置）",
    !shared.includes("@/lib/db") &&
      !shared.includes("node:") &&
      !shared.includes("from \"sharp\""),
    "",
  );

  check(
    "消息形状变了，缓存版本必须升（v4 起）",
    CACHE_BUSTER === "v4",
    CACHE_BUSTER,
  );
}

await main();
