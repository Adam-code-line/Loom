/**
 * 索引结构工作台数据装配（docs/04-知识区与Wiki/索引树可视化维护与自动归位方案.md §5.2）。
 *
 * 页面只调用这里：树来自统一读模型，最近变更来自导航审计表。
 * 不直接查 `WikiIndexNode`，也不在页面里重新拼归属口径。
 */

import { prisma } from "@/lib/db";
import { buildWikiStructureView, type WikiStructureView } from "./index-structure";
import { loadWikiIndexTree } from "./load-index-tree";

export interface WikiStructureChange {
  id: string;
  batchId: string;
  documentId: string;
  action: string;
  source: string;
  createdAt: number;
}

export interface WikiStructureAudit {
  /** 最近几条变更，只用于展示与定位，不是全量历史。 */
  recent: WikiStructureChange[];
  /**
   * 可撤销的最近一批。
   *
   * 最新一条是 `undo` 时返回 null：撤销记录本身不能再撤销，
   * 否则会按「此前没有导航行」的语义误删节点。
   */
  latestBatchId: string | null;
}

/** 只展示最近几条；审计全量留给后续的变更面板，不在这里冒充历史。 */
const RECENT_LIMIT = 6;
const SCAN_LIMIT = 12;

export async function loadWikiStructure(ownerId: string): Promise<{
  view: WikiStructureView;
  audit: WikiStructureAudit;
}> {
  const [navigation, rows] = await Promise.all([
    loadWikiIndexTree(ownerId),
    prisma.wikiIndexChange.findMany({
      where: { ownerId },
      orderBy: { createdAt: "desc" },
      take: SCAN_LIMIT,
      select: {
        id: true,
        batchId: true,
        documentId: true,
        action: true,
        source: true,
        createdAt: true,
      },
    }),
  ]);

  return {
    view: buildWikiStructureView(navigation),
    audit: {
      recent: rows.slice(0, RECENT_LIMIT).map((row) => ({
        id: row.id,
        batchId: row.batchId,
        documentId: row.documentId,
        action: row.action,
        source: row.source,
        createdAt: row.createdAt.getTime(),
      })),
      latestBatchId:
        rows[0] && rows[0].action !== "undo" ? rows[0].batchId : null,
    },
  };
}
