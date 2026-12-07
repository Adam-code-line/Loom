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
}
