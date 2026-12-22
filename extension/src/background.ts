/**
 * MV3 后台：右键菜单与投递。
 *
 * 三个动作：
 *   - 保存选中文字 → POST /api/external/inbox（正文投递，带页面 URL 做溯源）
 *   - 保存当前页面 → POST /api/external/clip（只发 URL，正文由服务端抓取）
 *   - 剪藏当前页正文 → 注入 Readability 在浏览器端提取正文，以 contentFormat: "html"
 *     投递 /api/external/inbox；提取为空或失败时自动回退 /api/external/clip
 *
 * 只有「剪藏当前页正文」会在用户点击时通过 activeTab 临时读取当前页 DOM；
 * 不申请 <all_urls>、不放常驻 content script。
 */
import {
  loadSettings,
  postJson,
  recordResult,
  selectionIdempotencyKey,
  type IngestResponse,
} from "./config.js";

const MENU_SELECTION = "loom-save-selection";
const MENU_PAGE = "loom-save-page";
const MENU_PAGE_CONTENT = "loom-clip-page-content";
/** 注入顺序固定：先 Readability（挂到隔离世界全局），再 extract（最后一条表达式是结果）。 */
const PAGE_CONTENT_SCRIPT_FILES = ["Readability.js", "extract.js"];

function createMenus(): void {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SELECTION,
      title: "保存选中文字到 Loom",
      contexts: ["selection"],
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: "保存当前页面到 Loom",
      contexts: ["page"],
    });
    chrome.contextMenus.create({
      id: MENU_PAGE_CONTENT,
      title: "剪藏当前页正文到 Loom",
      contexts: ["page"],
    });
  });
}

chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void handleClick(info.menuItemId, info.selectionText, info.pageUrl ?? tab?.url, tab);
});

async function handleClick(
  menuItemId: string | number,
  selectionText: string | undefined,
  pageUrl: string | undefined,
  tab: chrome.contextMenus.Tab | undefined,
): Promise<void> {
  const settings = await loadSettings();
  if (!settings.baseUrl || !settings.token) {
    await recordResult({
      ok: false,
      message: "尚未配置：请点扩展图标填写 Loom 地址与令牌",
      at: Date.now(),
    });
    return;
  }

  try {
    if (menuItemId === MENU_PAGE) {
      if (!pageUrl) throw new Error("拿不到当前页面地址");
      const result = await postJson(settings, "/api/external/clip", { url: pageUrl });
      await recordIngest(result, { created: "已存入 Inbox", duplicated: "该页面已在 Inbox 中" });
      return;
    }

    if (menuItemId === MENU_PAGE_CONTENT) {
      if (!pageUrl) throw new Error("拿不到当前页面地址");
      if (!/^https?:\/\//i.test(pageUrl)) {
        throw new Error("只支持 http/https 网页；浏览器内置页面或 PDF 无法剪藏");
      }
      if (tab?.id === undefined) throw new Error("拿不到当前标签页");

      const extracted = await extractPageContent(tab.id);
      if (!extracted) {
        try {
          const result = await postJson(settings, "/api/external/clip", { url: pageUrl });
          await recordIngest(result, {
            created: "已存入 Inbox（服务端抓取）",
            duplicated: "该页面已在 Inbox 中",
          });
        } catch (fallbackError) {
          throw new Error(`页内没提取到正文，服务端抓取也失败：${(fallbackError as Error).message}`);
        }
        return;
      }

      const result = await postJson(settings, "/api/external/inbox", {
        content: extracted.content,
        contentFormat: "html",
        title: extracted.title || undefined,
        sourceUrl: pageUrl,
        source: "extension",
        embeddedCount: extracted.embeddedCount,
      });
      await recordIngest(result, { created: "已存入 Inbox", duplicated: "该页面已在 Inbox 中" });
      return;
    }

    if (menuItemId === MENU_SELECTION) {
      const content = selectionText?.trim();
      if (!content) throw new Error("没有选中文字");
      const result = await postJson(settings, "/api/external/inbox", {
        content,
        sourceUrl: pageUrl,
        // 选中文字不是整页：用独立键去重，避免占掉该 URL 的整页幂等键。
        idempotencyKey: await selectionIdempotencyKey(pageUrl, content),
        source: "extension",
      });
      await recordIngest(result, { created: "已存入 Inbox", duplicated: "这段内容已在 Inbox 中" });
    }
  } catch (e) {
    await recordResult({
      ok: false,
      message: (e as Error).message,
      at: Date.now(),
    });
  }
}

async function recordIngest(
  result: IngestResponse,
  messages: { created: string; duplicated: string },
): Promise<void> {
  await recordResult({
    ok: true,
    message: result.duplicated ? messages.duplicated : messages.created,
    title: result.title,
    docId: result.docId,
    duplicated: result.duplicated,
    at: Date.now(),
  });
}

function isExtracted(
  value: unknown,
): value is { title?: unknown; content: string; embeddedCount?: unknown } {
  if (!value || typeof value !== "object") return false;
  const row = value as Record<string, unknown>;
  return row.ok === true && typeof row.content === "string" && row.content.trim().length > 0;
}

/** 浏览器端正文提取；注入失败或没提到正文返回 null（由调用方回退服务端抓取）。 */
async function extractPageContent(
  tabId: number,
): Promise<{ title: string; content: string; embeddedCount: number } | null> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      files: PAGE_CONTENT_SCRIPT_FILES,
    });
    const value = results[0]?.result;
    if (!isExtracted(value)) return null;
    const embeddedCount =
      typeof value.embeddedCount === "number" && Number.isFinite(value.embeddedCount)
        ? Math.max(0, Math.min(99, Math.floor(value.embeddedCount)))
        : 0;
    return {
      title: typeof value.title === "string" ? value.title.trim() : "",
      content: value.content,
      embeddedCount,
    };
  } catch {
    return null;
  }
}
