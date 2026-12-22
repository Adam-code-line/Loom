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

(() => {
  try {
    if (typeof Readability === "undefined") {
      return { ok: false, reason: "readability_missing" };
    }
    const clone = document.cloneNode(true) as Document;
    const article = new Readability(clone).parse();
    const content = (article?.content ?? "").trim();
    if (!content) return { ok: false, reason: "empty" };
    const title = (article?.title ?? "").trim() || (document.title ?? "").trim();
    return { ok: true, title, content };
  } catch {
    return { ok: false, reason: "exception" };
  }
})();
