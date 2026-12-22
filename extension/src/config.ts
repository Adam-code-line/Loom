/**
 * 扩展与 Loom 实例之间的共享层：配置存取、域名授权、JSON 投递。
 *
 * 只调用两个投递端点（inbox / clip），不调用搜索与读取——扩展拿到的令牌
 * 建议只带 inbox-write，撤销即失效。
 */

export interface ExtensionSettings {
  baseUrl: string;
  token: string;
}

export interface LastResult {
  ok: boolean;
  message: string;
  title?: string;
  docId?: string;
  duplicated?: boolean;
  at: number;
}

export interface IngestResponse {
  docId: string;
  title: string;
  duplicated: boolean;
}

const KEY_BASE_URL = "baseUrl";
const KEY_TOKEN = "token";
export const KEY_LAST_RESULT = "lastResult";

export async function loadSettings(): Promise<ExtensionSettings> {
  const stored = await chrome.storage.local.get([KEY_BASE_URL, KEY_TOKEN]);
  return {
    baseUrl: typeof stored[KEY_BASE_URL] === "string" ? (stored[KEY_BASE_URL] as string) : "",
    token: typeof stored[KEY_TOKEN] === "string" ? (stored[KEY_TOKEN] as string) : "",
  };
}

export async function saveSettings(settings: ExtensionSettings): Promise<void> {
  await chrome.storage.local.set({
    [KEY_BASE_URL]: settings.baseUrl,
    [KEY_TOKEN]: settings.token,
  });
}

export async function clearSettings(): Promise<void> {
  await chrome.storage.local.remove([KEY_BASE_URL, KEY_TOKEN, KEY_LAST_RESULT]);
}

/**
 * 地址规范化：只认 http(s)，去 hash/query 与路径尾斜杠。
 * 非法返回 null——不猜用户想连哪里。
 */
export function normalizeBaseUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  url.hash = "";
  url.search = "";
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

/** 运行时申请用的 origin 模式（只覆盖用户填写的实例，不申请 <all_urls>）。 */
export function originPattern(baseUrl: string): string | null {
  try {
    return `${new URL(baseUrl).origin}/*`;
  } catch {
    return null;
  }
}

/**
 * 确认/申请该实例域名的访问权限。
 *
 * 必须在用户手势里调用（右键菜单点击、弹窗按钮点击都算）；
 * 不在安装时申请全量权限，是这套扩展"最小权限"的落地。
 */
export async function ensureOriginPermission(baseUrl: string): Promise<boolean> {
  const pattern = originPattern(baseUrl);
  if (!pattern) return false;
  try {
    if (await chrome.permissions.contains({ origins: [pattern] })) return true;
    return await chrome.permissions.request({ origins: [pattern] });
  } catch {
    return false;
  }
}

/**
 * 选中文字的幂等键：同一页面 + 同一段文字重复保存会命中，
 * 但不占用整页 URL 的幂等键——否则之后「保存当前页面」会被误判为重复。
 */
export async function selectionIdempotencyKey(
  pageUrl: string | undefined,
  text: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(`${pageUrl ?? ""}\n${text}`);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  return `selection:${hex}`;
}

function asIngestResponse(data: unknown): IngestResponse | null {
  if (!data || typeof data !== "object") return null;
  const row = data as Record<string, unknown>;
  if (typeof row.docId !== "string" || typeof row.title !== "string") return null;
  return {
    docId: row.docId,
    title: row.title,
    duplicated: row.duplicated === true,
  };
}

/** POST 到投递端点；失败抛出可直接展示给用户的中文原因。 */
export async function postJson(
  settings: ExtensionSettings,
  path: "/api/external/inbox" | "/api/external/clip",
  body: Record<string, unknown>,
): Promise<IngestResponse> {
  if (!settings.baseUrl || !settings.token) {
    throw new Error("尚未配置 Loom 地址与令牌");
  }
  if (!(await ensureOriginPermission(settings.baseUrl))) {
    throw new Error("缺少该域名的访问授权，请打开扩展弹窗重新保存配置");
  }

  let res: Response;
  try {
    res = await fetch(`${settings.baseUrl}${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${settings.token}`,
      },
      body: JSON.stringify(body),
      // 覆盖服务端抓取 + 图片本地化总预算：避免弹窗长时间无反馈等待。
      signal: AbortSignal.timeout(60_000),
    });
  } catch (e) {
    const name = e && typeof e === "object" ? (e as { name?: string }).name : undefined;
    if (name === "TimeoutError" || name === "AbortError") {
      throw new Error("请求超时：实例长时间未响应");
    }
    throw new Error("请求失败：实例不可达或域名未授权");
  }

  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const reason =
      data && typeof data === "object" && typeof (data as { error?: unknown }).error === "string"
        ? (data as { error: string }).error
        : `请求失败（HTTP ${res.status}）`;
    throw new Error(reason);
  }

  const parsed = asIngestResponse(data);
  if (!parsed) throw new Error("响应格式不符，请确认地址指向 Loom 实例");
  return parsed;
}

/** 记录最近一次结果（弹窗读取）+ 角标提示。 */
export async function recordResult(result: LastResult): Promise<void> {
  await chrome.storage.local.set({ [KEY_LAST_RESULT]: result });
  await chrome.action.setBadgeText({ text: result.ok ? "✓" : "!" });
  await chrome.action.setBadgeBackgroundColor({
    color: result.ok ? "#2f7d4f" : "#b3261e",
  });
  setTimeout(() => {
    void chrome.action.setBadgeText({ text: "" });
  }, 5000);
}
