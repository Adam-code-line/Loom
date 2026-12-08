/**
 * 弹窗：配置实例/令牌 + 手动投递 + 展示最近一次结果。
 *
 * 配置保存时才申请该域名的访问权限（用户手势内），不在安装时索要 <all_urls>。
 */
import {
  KEY_LAST_RESULT,
  clearSettings,
  ensureOriginPermission,
  loadSettings,
  normalizeBaseUrl,
  postJson,
  recordResult,
  saveSettings,
  type LastResult,
} from "./config.js";

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`缺少元素 #${id}`);
  return node as T;
}

const baseUrlInput = el<HTMLInputElement>("base-url");
const tokenInput = el<HTMLInputElement>("token");
const contentInput = el<HTMLTextAreaElement>("content");
const titleInput = el<HTMLInputElement>("title");
const tagsInput = el<HTMLInputElement>("tags");
const sendButton = el<HTMLButtonElement>("send");
const statusLine = el<HTMLParagraphElement>("status");

function setStatus(message: string, ok: boolean): void {
  statusLine.textContent = message;
  statusLine.className = `status ${ok ? "ok" : "error"}`;
}

async function renderResult(): Promise<void> {
  const stored = await chrome.storage.local.get([KEY_LAST_RESULT]);
  const last = stored[KEY_LAST_RESULT] as LastResult | undefined;
  const box = el<HTMLElement>("result");
  const text = el<HTMLElement>("result-text");
  const link = el<HTMLAnchorElement>("open-link");

  if (!last) {
    box.classList.add("hidden");
    return;
  }

  box.classList.remove("hidden");
  box.classList.toggle("ok", last.ok);
  box.classList.toggle("error", !last.ok);
  text.textContent = last.ok
    ? `${last.message}${last.title ? `：${last.title}` : ""}`
    : last.message;

  const settings = await loadSettings();
  if (last.ok && settings.baseUrl) {
    link.href = `${settings.baseUrl}/docs`;
    link.classList.remove("hidden");
  } else {
    link.classList.add("hidden");
  }
}

async function saveConfig(): Promise<void> {
  const baseUrl = normalizeBaseUrl(baseUrlInput.value);
  const token = tokenInput.value.trim();
  if (!baseUrl) {
    setStatus("地址不合法：需要 http(s) 完整地址", false);
    return;
  }
  if (!token) {
    setStatus("请填写令牌", false);
    return;
  }
  if (!(await ensureOriginPermission(baseUrl))) {
    setStatus("未获得该域名授权（浏览器可能已拒绝）", false);
    return;
  }
  await saveSettings({ baseUrl, token });
  baseUrlInput.value = baseUrl;
  setStatus("已保存，可以开始投递", true);
}

async function clearConfig(): Promise<void> {
  await clearSettings();
  baseUrlInput.value = "";
  tokenInput.value = "";
  setStatus("已清除配置", true);
  await renderResult();
}

async function submitContent(): Promise<void> {
  const content = contentInput.value.trim();
  if (!content) {
    setStatus("正文不能为空", false);
    return;
  }
  const tags = tagsInput.value
    .split(/[,，\s]+/)
    .map((tag) => tag.trim())
    .filter(Boolean)
    .slice(0, 10);
  const title = titleInput.value.trim();

  const settings = await loadSettings();
  if (!settings.baseUrl || !settings.token) {
    setStatus("先配置实例与令牌", false);
    el<HTMLDetailsElement>("settings-card").open = true;
    return;
  }

  sendButton.disabled = true;
  try {
    const result = await postJson(settings, "/api/external/inbox", {
      content,
      title: title || undefined,
      tags,
      source: "extension",
    });
    contentInput.value = "";
    titleInput.value = "";
    tagsInput.value = "";
    await recordResult({
      ok: true,
      message: result.duplicated ? "内容已在 Inbox 中" : "已存入 Inbox",
      title: result.title,
      docId: result.docId,
      duplicated: result.duplicated,
      at: Date.now(),
    });
    setStatus("", true);
    await renderResult();
  } catch (e) {
    setStatus((e as Error).message, false);
  } finally {
    sendButton.disabled = false;
  }
}

async function init(): Promise<void> {
  const settings = await loadSettings();
  baseUrlInput.value = settings.baseUrl;
  tokenInput.value = settings.token;
  if (!settings.baseUrl || !settings.token) {
    el<HTMLDetailsElement>("settings-card").open = true;
  }

  el<HTMLButtonElement>("save").addEventListener("click", () => void saveConfig());
  el<HTMLButtonElement>("clear").addEventListener("click", () => void clearConfig());
  el<HTMLFormElement>("compose").addEventListener("submit", (event) => {
    event.preventDefault();
    void submitContent();
  });

  await renderResult();
}

void init();
