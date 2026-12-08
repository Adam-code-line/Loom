/**
 * MV3 后台：右键菜单位 + 投递。
 *
 * 两个动作：
 *   - 保存选中文字 → POST /api/external/inbox（正文投递，带页面 URL 做溯源）
 *   - 保存当前页面 → POST /api/external/clip（只发 URL，正文由服务端抓取）
 *
 * 扩展保持薄：不在本地提取正文、不注入 content script、不读页面全文。
 */
import { loadSettings, postJson, recordResult, selectionIdempotencyKey } from "./config.js";

const MENU_SELECTION = "loom-save-selection";
const MENU_PAGE = "loom-save-page";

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
  });
}

chrome.runtime.onInstalled.addListener(createMenus);
chrome.runtime.onStartup.addListener(createMenus);

chrome.contextMenus.onClicked.addListener((info, tab) => {
  void handleClick(info.menuItemId, info.selectionText, info.pageUrl ?? tab?.url);
});

async function handleClick(
  menuItemId: string | number,
  selectionText: string | undefined,
  pageUrl: string | undefined,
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
      await recordResult({
        ok: true,
        message: result.duplicated ? "该页面已在 Inbox 中" : "已存入 Inbox",
        title: result.title,
        docId: result.docId,
        duplicated: result.duplicated,
        at: Date.now(),
      });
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
      await recordResult({
        ok: true,
        message: result.duplicated ? "这段内容已在 Inbox 中" : "已存入 Inbox",
        title: result.title,
        docId: result.docId,
        duplicated: result.duplicated,
        at: Date.now(),
      });
    }
  } catch (e) {
    await recordResult({
      ok: false,
      message: (e as Error).message,
      at: Date.now(),
    });
  }
}
