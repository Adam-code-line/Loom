/** Wiki 首页的视图模型（由 RSC 组装，展示组件只读）。 */

export interface WikiBriefView {
  state: "active" | "pending" | "doc" | "empty";
  title?: string;
  preview?: string;
  timeLabel?: string;
  isToday?: boolean;
  taskId?: string;
  taskStatus?: string;
  docId?: string;
}

export interface WikiCatalogPage {
  id: string;
  title: string;
  /** 最后一次真实写入时间（维护区显示「生成于」）。 */
  updatedAt?: number;
  /** 人工编辑过 / 旧页 → 自动维护已暂停。 */
  frozen?: boolean;
  /** 正文导语：分区门户简介卡直接用它，不另起一次查询。 */
  lead?: string;
}
