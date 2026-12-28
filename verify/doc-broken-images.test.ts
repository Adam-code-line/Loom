import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

/**
 * 正文失效图片的占位提示（2026-12-28）。
 *
 * 背景：老剪藏正文里是源站外链（签名 CDN 过期后 403），破图时浏览器只画 alt，
 * 视觉上就是"图片位置剩一串文件名"。回填脚本救不回的图必须给人话提示。
 *
 * 锁住机制本身（具体交互靠浏览器验收）：
 *   1. DocEditor 在容器捕获阶段监听 error，并把 alt 换成人话 + 打 data-broken；
 *   2. 挂载前已失败的图不会再触发 error，必须扫一遍存量（complete + naturalWidth）；
 *   3. 占位样式在 globals.css，颜色只走 tokens。
 */
const editor = readFileSync("src/components/docs/DocEditor.tsx", "utf8");
const css = readFileSync("src/app/globals.css", "utf8");

describe("正文失效图片占位（doc-broken-images）", () => {
  it("DocEditor 捕获阶段监听 error 并标记失效图片", () => {
    expect(editor).toContain('root.addEventListener("error", onError, true)');
    expect(editor).toContain('img.dataset.broken = "1"');
  });

  it("失效图片给出人话提示（不再只显示文件名）", () => {
    expect(editor).toContain('img.alt = "图片无法加载（原图链接可能已失效）"');
  });

  it("存量失败图补扫（complete 但 naturalWidth 为 0，不会再触发 error）", () => {
    expect(editor).toContain("img.complete && img.naturalWidth === 0");
  });

  it("编辑态新插入的图片也在观察范围（MutationObserver + 卸载时断开）", () => {
    expect(editor).toContain("new MutationObserver");
    expect(editor).toContain("observer.disconnect()");
  });

  it("占位样式走 tokens（muted 底 + 虚线边 + 居中提示）", () => {
    expect(css).toContain('img[data-broken="1"]');
    expect(css).toMatch(/img\[data-broken="1"\][\s\S]{0,400}background:\s*hsl\(var\(--muted\)/);
    expect(css).toMatch(/img\[data-broken="1"\][\s\S]{0,400}text-align:\s*center/);
  });
});
