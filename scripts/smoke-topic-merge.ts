import process from "node:process";

import { prisma } from "../src/lib/db";
import { docWriteData } from "../src/lib/db-mappers";
import { createDoc } from "../src/lib/documents/types";
import { loadDocListPage } from "../src/lib/documents/list";
import { mergeTopics, unmergeTopic, MERGE_SNAPSHOT_NOTE } from "../src/lib/wiki/merge-topics";

/**
 * 主题页合并的真实库冒烟（`主题页重复编译防护与合并方案` §4.5 P1 验收）。
 *
 *   pnpm tsx scripts/smoke-topic-merge.ts
 *
 * 为什么要这个脚本：合并的纯函数在 `verify/merge-topics.test.ts` 里锁住，
 * 但「来源关系表双写 / 索引节点删除 / 版本快照 / 读路径排除 / unmerge 还原」
 * 只能连库验证。脚本用一次性用户跑完整链路，结束时清理全部痕迹。
 */

function assert(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

async function main(): Promise<void> {
  const ownerId = `smoke_merge_${Date.now().toString(36)}`;
  const email = `${ownerId}@smoke.local`;
  await prisma.user.create({ data: { id: ownerId, email, name: "合并冒烟" } });

  try {
    const makeDoc = async (input: {
      id: string;
      title: string;
      content: string;
      docKind?: string;
      tags?: string[];
      sourceDocIds?: string[];
      pinned?: boolean;
    }) => {
      const doc = createDoc({
        id: input.id,
        title: input.title,
        content: input.content,
        tags: input.tags ?? [],
        sourceDocIds: input.sourceDocIds ?? [],
        pinned: input.pinned ?? false,
      });
      await prisma.document.create({
        data: { ...docWriteData(doc), ownerId, docKind: input.docKind ?? "" },
      });
    };

    // 三份正式来源文档
    for (const id of ["doc_src1", "doc_src2", "doc_src3"]) {
      await makeDoc({ id, title: `素材 ${id}`, content: `${id} 的正文` });
    }

    // 两篇同源主题页（B 是要被并入的那篇：来源更多、置顶）
    const canonicalContent = [
      "# 体检报告",
      "",
      "## 结论",
      "",
      "血脂偏高，需要调整饮食。",
      "",
      "## 依据",
      "",
      "- doc_src1 显示总胆固醇偏高",
      "",
      "## 相关主题",
      "",
      "- [[养生]]",
    ].join("\n");
    const redirectContent = [
      "# 孤儿文档",
      "",
      "## 依据",
      "",
      "- doc_src1 显示总胆固醇偏高",
      "",
      "- doc_src3 显示睡眠不足影响代谢",
      "",
      "## 待确认",
      "",
      "- 是否需要药物干预待医生确认",
      "",
      "## 背景",
      "",
      "这是 2026 年的体检素材。",
    ].join("\n");
    await makeDoc({
      id: "doc_topic_a",
      title: "体检报告",
      content: canonicalContent,
      docKind: "synthesis",
      tags: ["体检"],
      sourceDocIds: ["doc_src1", "doc_src2"],
    });
    await makeDoc({
      id: "doc_topic_b",
      title: "孤儿文档",
      content: redirectContent,
      docKind: "synthesis",
      tags: ["体检", "孤儿文档"],
      sourceDocIds: ["doc_src1", "doc_src2", "doc_src3"],
      pinned: true,
    });
    // 被并页在当前索引里有一个节点（合并必须删掉并留审计）。
    await makeDoc({ id: "doc_index", title: "体检索引", content: "索引页", docKind: "index" });
    await prisma.wikiIndexNode.create({
      data: { documentId: "doc_index", ownerId, parentId: null, position: 0 },
    });
    await prisma.wikiIndexNode.create({
      data: { documentId: "doc_topic_b", ownerId, parentId: "doc_index", position: 0 },
    });

    const merged = await mergeTopics({
      ownerId,
      fromDocId: "doc_topic_b",
      intoDocId: "doc_topic_a",
      actorId: ownerId,
    });
    assert(merged.ok, `合并失败：${merged.message ?? merged.reason}`);

    const canonical = await prisma.document.findUniqueOrThrow({
      where: { id: "doc_topic_a" },
      select: {
        content: true,
        sourceDocIds: true,
        tags: true,
        pinned: true,
        semanticsHash: true,
        searchText: true,
        blocks: true,
      },
    });
    const redirect = await prisma.document.findUniqueOrThrow({
      where: { id: "doc_topic_b" },
      select: { mergedIntoDocId: true, content: true },
    });
    const sourceRows = await prisma.documentSource.findMany({
      where: { docId: "doc_topic_a" },
      select: { sourceDocId: true },
    });
    const node = await prisma.wikiIndexNode.findUnique({ where: { documentId: "doc_topic_b" } });
    const change = await prisma.wikiIndexChange.findFirst({
      where: { ownerId, documentId: "doc_topic_b", action: "remove" },
    });
    const snapshot = await prisma.documentRevision.findFirst({
      where: { documentId: "doc_topic_a", note: { startsWith: MERGE_SNAPSHOT_NOTE } },
      select: { content: true },
    });
    const list = await loadDocListPage({ ownerId }, "", { skip: 0, take: 50 });

    const sources = (JSON.parse(canonical.sourceDocIds) as string[]).slice().sort();
    const tags = (JSON.parse(canonical.tags) as string[]).slice().sort();
    const countOnce = (needle: string) => canonical.content.split(needle).length - 1;

    assert(JSON.stringify(sources) === JSON.stringify(["doc_src1", "doc_src2", "doc_src3"]), `来源并集错误：${sources.join(",")}`);
    assert(JSON.stringify(tags) === JSON.stringify(["体检", "孤儿文档"].sort()), `标签并集错误：${tags.join(",")}`);
    assert(canonical.pinned, "置顶没有继承");
    assert(sourceRows.length === 3, `关系表未双写：${sourceRows.length} 行`);
    assert(canonical.content.includes("## 待确认"), "缺少补齐的「待确认」小节");
    assert(canonical.content.includes("> 并入自《孤儿文档》"), "缺少「并入自」锚点");
    assert(!canonical.content.includes("## 背景"), "其它小节被写成了二级标题");
    assert(canonical.content.includes("**背景**"), "其它小节没有折进依据");
    assert(countOnce("doc_src1 显示总胆固醇偏高") === 1, "重复段落没有去重");
    assert(canonical.semanticsHash === "", "语义哈希没有失效");
    assert(canonical.searchText.length > 0 && canonical.blocks.length > 0, "派生列没有重算");
    assert(redirect.mergedIntoDocId === "doc_topic_a", "被并页没有置重定向");
    assert(redirect.content === redirectContent, "被并页正文被改动了（应保持不变）");
    assert(node === null, "被并页的索引节点没有删除");
    assert(change !== null, "索引节点删除没有审计");
    assert(snapshot?.content === canonicalContent, "合并前快照不正确");
    assert(!list.docs.some((doc) => doc.id === "doc_topic_b"), "被并页仍然出现在文档列表");

    const unmerged = await unmergeTopic({ ownerId, docId: "doc_topic_b", actorId: ownerId });
    assert(unmerged.ok, `撤销合并失败：${unmerged.message ?? unmerged.reason}`);
    const restored = await prisma.document.findUniqueOrThrow({
      where: { id: "doc_topic_a" },
      select: { content: true },
    });
    const reopened = await prisma.document.findUniqueOrThrow({
      where: { id: "doc_topic_b" },
      select: { mergedIntoDocId: true },
    });
    assert(restored.content === canonicalContent, "撤销合并没有恢复合并前正文");
    assert(reopened.mergedIntoDocId === null, "撤销合并没有清掉重定向");

    console.log("PASS 主题页合并冒烟：来源/标签并集、四节合并、索引节点、版本快照、列表排除、unmerge 全部符合");
  } finally {
    // 清理：无外键的审计表按 owner 显式删除，其余随用户级联。
    await prisma.wikiUpdate.deleteMany({ where: { ownerId } }).catch(() => undefined);
    await prisma.wikiIndexChange.deleteMany({ where: { ownerId } }).catch(() => undefined);
    await prisma.wikiIssue.deleteMany({ where: { ownerId } }).catch(() => undefined);
    await prisma.user.delete({ where: { id: ownerId } }).catch(() => undefined);
    await prisma.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error("FAIL 主题页合并冒烟：", error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
