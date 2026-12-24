import { prisma } from "@/lib/db";
import { PROFILE_DOC_KIND } from "@/lib/documents/taxonomy";

import {
  PROFILE_SECTION_MAX_CHARS,
  profileInjectionEnabled,
  renderProfileSection,
} from "./profile-render";

/**
 * 画像文档的读路径（批 5 A7「记忆即文档」）。
 *
 * 与 `profile-render.ts` 分工：渲染与预算在那边（纯函数，verify 直测），
 * 这里只负责「谁算画像」——`docKind=profile` + 非草稿 + 本人所有。
 *
 * 画像**不过团队共享**：它是个人的偏好与背景，别人的画像不该进你的对话，
 * 所以这里用 ownerId 而不是可见性谓词（与检索链的可见性口径刻意不同）。
 */

/** 一次最多注入几篇画像（最近的在前）。 */
const MAX_PROFILE_DOCS = 3;

export { PROFILE_SECTION_MAX_CHARS, profileInjectionEnabled, renderProfileSection };

export interface ProfileSection {
  text: string;
  /** 实际参与渲染的画像篇数（供事件与排查）。 */
  docs: number;
}

/**
 * 本人的画像文档 id（最近更新的一篇）；没有返回 null。
 *
 * 给页面入口用：已有画像就直接打开，避免每次点「我的画像」都新建一份。
 */
export async function loadProfileDocId(ownerId: string): Promise<string | null> {
  const row = await prisma.document.findFirst({
    where: { ownerId, inbox: false, docKind: PROFILE_DOC_KIND },
    orderBy: { updatedAt: "desc" },
    select: { id: true },
  });
  return row?.id ?? null;
}

/**
 * 读本人的画像并渲染成注入小节；没有画像 / 未启用 / 全部为空 → null。
 */
export async function loadProfileSection(ownerId: string): Promise<ProfileSection | null> {
  if (!profileInjectionEnabled()) return null;
  const docs = await prisma.document.findMany({
    where: { ownerId, inbox: false, docKind: PROFILE_DOC_KIND },
    orderBy: { updatedAt: "desc" },
    take: MAX_PROFILE_DOCS,
    select: { title: true, content: true },
  });
  const text = renderProfileSection(docs, PROFILE_SECTION_MAX_CHARS);
  return text ? { text, docs: docs.length } : null;
}
