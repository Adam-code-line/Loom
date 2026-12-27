/**
 * 图片引入对话的守卫（图片画廊与对话图片引用方案 §7.2）：
 *
 * 1. 输入注入总线带 `imageRef`，且只带 id（不带 dataUrl，避免事件里塞整张图）；
 * 2. 压缩规则：长边等比缩放、已达标原样透传、上限与聊天图片通道同源；
 * 3. 右栏与输入栏的接线不绕过压缩（静态守卫，防有人改成直接塞原图）。
 *
 * 跑法：npx vitest run verify/chat-image-attach.test.ts
 */
import { readFile } from "node:fs/promises";
import path from "node:path";

import {
  emitImageAttach,
  subscribeInputInject,
  type InputInject,
} from "../src/lib/chat/input-inject";
import { fitWithin, CHAT_IMAGE_MAX_EDGE } from "../src/lib/chat/image-compress";
import { applyImageContext } from "../src/lib/chat/image-context";
import { MAX_IMAGE_BYTES, MAX_IMAGES_PER_MESSAGE } from "../src/lib/chat/image-context";

import { check } from "./_harness";

async function readSource(relative: string): Promise<string> {
  return readFile(path.join(process.cwd(), relative), "utf8");
}

async function main() {
  // ── 1. 注入总线：只传 id + 展示信息 ────────────────────────────
  const received: InputInject[] = [];
  const off = subscribeInputInject((inject) => received.push(inject));
  emitImageAttach({
    attachmentId: "att-1",
    name: "diagram.png",
    mimeType: "image/png",
    docId: "doc-1",
    docTitle: "架构笔记",
  });
  off();
  const inject = received[0];
  check(
    "emitImageAttach 分发 imageRef（含来源文档），且不带 docRef / 正文",
    received.length === 1 &&
      inject.imageRef?.attachmentId === "att-1" &&
      inject.imageRef?.docTitle === "架构笔记" &&
      inject.docRef === undefined &&
      inject.text === "",
    JSON.stringify(inject),
  );
  check(
    "imageRef 里没有 dataUrl（图片本体由输入栏回源拉取）",
    !Object.prototype.hasOwnProperty.call(inject.imageRef ?? {}, "dataUrl"),
  );

  const afterOff: InputInject[] = [];
  emitImageAttach({ attachmentId: "att-2", name: "b.png", mimeType: "image/png" });
  check("退订后不再收到注入（不会跨组件泄漏）", afterOff.length === 0 && received.length === 1);

  // ── 2. 压缩规则：等比缩放 + 上限同源 ───────────────────────────
  check(
    "fitWithin 按长边等比缩放（4000×2000 → 2048×1024）",
    JSON.stringify(fitWithin(4000, 2000, CHAT_IMAGE_MAX_EDGE)) ===
      JSON.stringify({ width: 2048, height: 1024 }),
    JSON.stringify(fitWithin(4000, 2000, CHAT_IMAGE_MAX_EDGE)),
  );
  check(
    "fitWithin 不放大、不产生 0 尺寸",
    JSON.stringify(fitWithin(100, 50, 2048)) === JSON.stringify({ width: 100, height: 50 }) &&
      fitWithin(0, 0, 2048).width >= 1,
    JSON.stringify(fitWithin(0, 0, 2048)),
  );
  check(
    "聊天图片上限沿用 image-context（单张 2MB / 单条 4 张）",
    MAX_IMAGE_BYTES === 2 * 1024 * 1024 && MAX_IMAGES_PER_MESSAGE === 4,
  );

  // P2：模型无视觉时，占位文本要带上图片描述（引入对话时不白丢信息）。
  const [withCaption] = applyImageContext(
    [
      {
        role: "user",
        content: "看看这张图",
        images: [
          {
            mimeType: "image/png",
            dataUrl: "data:image/png;base64,AAAA",
            caption: "三层服务架构图",
          },
        ],
      },
    ],
    { supportsVision: false },
  );
  check(
    "无视觉模型时占位文本附带图片描述",
    withCaption.content.includes("三层服务架构图") && withCaption.images === undefined,
    withCaption.content,
  );

  // ── 3. 接线守卫：引入路径必须压缩，右栏 Tab 必须存在 ────────────
  const inputBar = await readSource("src/components/chat/InputBar.tsx");
  check(
    "InputBar 对 imageRef 走 compressBlobToImage，再 addImages",
    inputBar.includes("compressBlobToImage") &&
      inputBar.includes("inject.imageRef") &&
      inputBar.indexOf("compressBlobToImage(await res.blob())") > 0,
  );

  const sidebar = await readSource("src/components/chat/DocSidebarContent.tsx");
  check(
    "右栏「图片」Tab 渲染 ChatImageGalleryPanel",
    sidebar.includes('tab === "images"') && sidebar.includes("ChatImageGalleryPanel"),
  );

  const panel = await readSource("src/components/chat/ChatImageGalleryPanel.tsx");
  check(
    "右栏图片面板只走 /api/gallery + 注入总线（不直接发对话请求）",
    panel.includes("fetchGalleryImages") &&
      panel.includes("emitImageAttach") &&
      !panel.includes("/api/chat"),
  );

  // ── 4. `/c/new?image=`：服务端取图、输入栏挂载即预挂，不自动发送 ─────
  const newPage = await readSource("src/app/c/new/page.tsx");
  check(
    "新对话页按可见性取图并交给 ChatPanel（不自动发送）",
    newPage.includes("loadGalleryItem") &&
      newPage.includes("initialImage") &&
      !newPage.includes("sendMessage"),
  );

  const chatPanel = await readSource("src/components/chat/ChatPanel.tsx");
  check(
    "ChatPanel 把 initialImage 透传到输入栏",
    chatPanel.includes("initialImage={initialImage}") &&
      chatPanel.includes("initialImage?: ImageAttachRef"),
  );

  check(
    "InputBar 用 ref 守卫只预挂一次（StrictMode 双跑不重复引入）",
    inputBar.includes("initialImageAttached") && inputBar.includes("attachImageRef(initialImage)"),
  );

  const galleryWorkspace = await readSource("src/components/gallery/GalleryWorkspace.tsx");
  check(
    "画廊详情的「问问 AI」只带 image 参数（不自动发送）",
    galleryWorkspace.includes("/c/new?image=") && !galleryWorkspace.includes("sendMessage"),
  );
}

await main();
