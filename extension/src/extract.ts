/**
 * 注入页面的正文提取脚本（经典脚本：无 import / export）。
 *
 * 由 background 通过 chrome.scripting.executeScript 与 Readability.js 同批注入，
 * 在该页面的隔离世界里读取 DOM（浏览器已执行完脚本，流式隐藏壳已展开），
 * 最后一个表达式的值即注入结果。页面内容一律当不可信数据，只回传字符串。
 */
declare class Readability {
  constructor(doc: Document, options?: { charThreshold?: number });
  parse(): { title?: string | null; content?: string | null } | null;
}

function largestSrcsetUrl(srcset: string): string | null {
  let best: { url: string; weight: number } | null = null;
  for (const part of srcset.split(",")) {
    const [url = "", descriptor = ""] = part.trim().split(/\s+/);
    if (!url || /^data:/i.test(url)) continue;
    const weight = Number.parseFloat(descriptor) || 0;
    if (!best || weight >= best.weight) best = { url, weight };
  }
  return best?.url ?? null;
}

(() => {
  try {
    if (typeof Readability === "undefined") {
      return { ok: false, reason: "readability_missing" };
    }
    const clone = document.cloneNode(true) as Document;
    // 懒加载图片兜底：未滚动到的 img 往往只有 data-src，Readability 会漏掉。
    // 与服务端剪藏（LAZY_SRC_ATTRS）同一口径，并解析成绝对 URL（供服务端图片本地化）。
    for (const img of Array.from(clone.querySelectorAll("img"))) {
      const rawSrc = (img.getAttribute("src") ?? "").trim();
      const lazySrc =
        ["data-src", "data-lazy-src", "data-original"]
          .map((attr) => (img.getAttribute(attr) ?? "").trim())
          .find(Boolean) ?? "";
      let src = rawSrc;
      if (!src || /^data:/i.test(src)) src = lazySrc;
      if (!src) src = largestSrcsetUrl(img.getAttribute("srcset") ?? "") ?? "";
      if (src && !/^data:/i.test(src)) {
        try {
          img.setAttribute("src", new URL(src, document.baseURI).toString());
        } catch {
          // 无法解析的地址保留原样，交给后续链路处理。
        }
      }
    }
    // Readability 前统计主容器里的交互/嵌入节点（iframe/canvas/object/embed）：
    // Readability 会移除它们，服务端只能靠这个可选数字补「原文含 N 个交互图或动画」提示。
    const embeddedScope = clone.querySelector("article, main") ?? clone.body;
    const embeddedCount = embeddedScope
      ? Math.min(99, embeddedScope.querySelectorAll("iframe, canvas, object, embed").length)
      : 0;
    const article = new Readability(clone).parse();
    const content = (article?.content ?? "").trim();
    if (!content) return { ok: false, reason: "empty" };
    const title = (article?.title ?? "").trim() || (document.title ?? "").trim();
    return { ok: true, title, content, embeddedCount };
  } catch {
    return { ok: false, reason: "exception" };
  }
})();
