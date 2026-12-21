import type { QueryClient } from "@tanstack/react-query";

import type { Doc, DocSummary } from "@/lib/documents/types";

/**
 * 文档取数的 queryKey 与客户端取数函数（供对话页文档侧栏等客户端组件用）。
 *
 * 与 conversation.ts 同一条规矩：这个模块不能 import prisma——它会被
 * 客户端组件引用。列表与详情都走 HTTP，权限过滤在服务端 API 里
 * （列表按 ownerId，详情走 docVisibleWhere 可见性谓词）。
 */

/** 列表缓存粒度 = 一个搜索词 × 草稿口径（空串 = 不带检索的默认列表）。 */
export function documentsKey(
  q = "",
  inbox: "exclude" | "all" = "exclude",
): readonly ["documents", string, string] {
  return ["documents", q, inbox] as const;
}

/** 文档详情缓存粒度 = 一份文档。 */
export function documentKey(id: string): readonly ["document", string] {
  return ["document", id] as const;
}

/** 当前对话产出缓存粒度 = 一个会话沉淀的文档列表。 */
export function conversationOutputsKey(
  conversationId: string,
): readonly ["conversation-outputs", string] {
  return ["conversation-outputs", conversationId] as const;
}

/**
 * 文档列表（DocSummary，不含正文）。q 非空时走服务端分词检索。
 * `inbox: "all"` 显式把草稿也纳入（对话侧栏要它，逐行有草稿标记）；
 * 默认口径与列表页一致：不含草稿（主流程审查 M6）。
 */
export async function fetchDocuments(
  q: string,
  signal?: AbortSignal,
  inbox: "exclude" | "all" = "exclude",
): Promise<DocSummary[]> {
  const params = new URLSearchParams();
  const keyword = q.trim();
  if (keyword) params.set("q", keyword);
  if (inbox === "all") params.set("inbox", "all");
  const suffix = params.toString();
  const res = await fetch(`/api/documents${suffix ? `?${suffix}` : ""}`, { signal });
  if (!res.ok) {
    throw new Error("文档列表加载失败");
  }
  const data = (await res.json()) as { documents?: DocSummary[] };
  return data.documents ?? [];
}

/**
 * 当前对话沉淀的文档（含草稿）：复用文档列表读模型，只加来源对话过滤。
 * 与文档界面同源，保存 / 整理产出后通过 `invalidateDocCaches` 一起刷新。
 */
export async function fetchConversationOutputs(
  conversationId: string,
  signal?: AbortSignal,
): Promise<DocSummary[]> {
  const params = new URLSearchParams({ inbox: "all", sourceConversationId: conversationId });
  const res = await fetch(`/api/documents?${params.toString()}`, { signal });
  if (!res.ok) {
    throw new Error("对话产出加载失败");
  }
  const data = (await res.json()) as { documents?: DocSummary[] };
  return data.documents ?? [];
}

/** 保存 / 整理产出后统一失效文档相关缓存（模型缓存 + 对话产出 + 预览）。 */
export function invalidateDocCaches(queryClient: QueryClient): void {
  void queryClient.invalidateQueries({ queryKey: ["documents"] });
  void queryClient.invalidateQueries({ queryKey: ["document"] });
  void queryClient.invalidateQueries({ queryKey: ["conversation-outputs"] });
}

/** 单份文档（含正文 markdown）。 */
export async function fetchDocument(
  id: string,
  signal?: AbortSignal,
): Promise<Doc> {
  const res = await fetch(`/api/documents/${id}`, { signal });
  if (res.status === 404) {
    throw new Error(`文档不存在：${id}`);
  }
  if (!res.ok) {
    throw new Error("加载文档失败");
  }
  const data = (await res.json()) as { document?: Doc };
  if (!data.document) {
    throw new Error("加载文档失败");
  }
  return data.document;
}
