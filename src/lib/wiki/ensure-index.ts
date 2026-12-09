import { prisma } from "@/lib/db";
import { docWriteData } from "@/lib/db-mappers";
import { createDoc } from "@/lib/documents/types";
import { logEvent } from "@/lib/observability";

import { contentHash } from "./content-hash";
import { buildIndexPage, INDEX_PAGE_TITLE } from "./index-page";
import { loadTopicIndex } from "./load";
import { syncDocumentLinks } from "./links-sync";

/**
 * 索引页的写入口（Wiki 能力补强 P1-1，IO 层）。
 *
 * 「派生数据在写入点一起算」：主题页新建 / 转正 / 并入 / 改标题 / 删除后，
 * 调用本函数重建一篇 `docKind="index"`、标题固定的索引页。
 *
 * 四条硬规矩：
 *   1. **人改即冻结**：`derivedHash` 与当前 content 哈希不一致 = 人工编辑过，
 *      停止覆盖并返回 frozen（与 semanticsHash 的人工接管先例同款）；
 *   2. **空串视为人工/旧页**：首次上线不覆盖已存在的同名索引页（只建新的）；
 *   3. **幂等**：生成内容哈希与上次相同就不写库、不产生版本；
 *   4. **失败静默**：索引页是派生数据，重建失败不挡主题页的正常写入。
 */

export type EnsureIndexOutcome = "created" | "updated" | "unchanged" | "frozen" | "empty" | "error";

/** 索引页写入决策（纯函数，verify 直测冻结/幂等语义）。 */
export function decideIndexWrite(
  existing: { content: string; derivedHash: string } | null,
  pageHash: string,
  options?: { force?: boolean },
): "created" | "updated" | "unchanged" | "frozen" {
  if (!existing) return "created";
  const currentHash = contentHash(existing.content);
  if (!options?.force) {
    // 有生成记录但内容被改过 / 没有记录但已有正文（旧页或人工页）→ 冻结。
    if (existing.derivedHash ? currentHash !== existing.derivedHash : existing.content.trim().length > 0) {
      return "frozen";
    }
  }
  return currentHash === pageHash ? "unchanged" : "updated";
}

export interface EnsureIndexResult {
  outcome: EnsureIndexOutcome;
  docId?: string;
  /** 生成内容哈希（created / updated / unchanged 时有值）。 */
  hash?: string;
}

export async function ensureIndexPage(
  ownerId: string,
  options?: { force?: boolean },
): Promise<EnsureIndexResult> {
  try {
    const bundle = await loadTopicIndex(ownerId);
    // 空库不建页：一页"还没有主题"的索引没有存在意义（空库交给 Wiki 首页空状态）。
    if (bundle.index.topics.length === 0) {
      logEvent("wiki.index", { outcome: "empty" });
      return { outcome: "empty" };
    }

    const page = buildIndexPage(bundle.index);
    const existing = await prisma.document.findFirst({
      where: { ownerId, docKind: "index", title: INDEX_PAGE_TITLE },
      orderBy: { updatedAt: "desc" },
      select: { id: true, content: true, derivedHash: true },
    });

    const decision = decideIndexWrite(existing, page.hash, options);
    if (decision === "frozen") {
      logEvent("wiki.index", {
        outcome: "frozen",
        docId: existing?.id.slice(0, 8),
        reason: existing?.derivedHash ? "edited" : "legacy",
      });
      return { outcome: "frozen", docId: existing?.id };
    }
    if (decision === "created" || !existing) {
      const doc = createDoc({ title: page.title, content: page.content, inbox: false });
      const created = await prisma.document.create({
        data: { ...docWriteData(doc), ownerId, docKind: "index", derivedHash: page.hash },
        select: { id: true },
      });
      await syncDocumentLinks(created.id, ownerId, doc.content);
      logEvent("wiki.index", { outcome: "created", docId: created.id.slice(0, 8), hash: page.hash });
      return { outcome: "created", docId: created.id, hash: page.hash };
    }

    // 生成内容没变：只补 derivedHash（可能是旧版本缺列），不产生版本。
    if (decision === "unchanged") {
      if (existing.derivedHash !== page.hash) {
        await prisma.document.update({
          where: { id: existing.id },
          data: { derivedHash: page.hash },
        });
      }
      logEvent("wiki.index", { outcome: "unchanged", docId: existing.id.slice(0, 8), hash: page.hash });
      return { outcome: "unchanged", docId: existing.id, hash: page.hash };
    }

    const doc = createDoc({ id: existing.id, title: page.title, content: page.content, inbox: false });
    const write = docWriteData(doc);
    const { id: _omit, ...updateData } = write;
    await prisma.document.update({
      where: { id: existing.id },
      data: { ...updateData, derivedHash: page.hash },
    });
    await syncDocumentLinks(existing.id, ownerId, page.content);
    logEvent("wiki.index", { outcome: "updated", docId: existing.id.slice(0, 8), hash: page.hash });
    return { outcome: "updated", docId: existing.id, hash: page.hash };
  } catch (error) {
    // 派生数据失败静默：主题页已经写成功了，索引下次重建会对齐。
    logEvent("wiki.index", {
      outcome: "error",
      reason: error instanceof Error ? error.message.slice(0, 120) : "unknown",
    });
    return { outcome: "error" };
  }
}
