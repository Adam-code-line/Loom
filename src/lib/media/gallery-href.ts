/**
 * 图片画廊的 URL 状态（可分享、可后退、可直接拼）。
 *
 * 页面（RSC）与客户端组件（筛选 chips / 详情）共用这一份拼法，
 * 不各自拼 query——每加一个筛选都要能在一处看到完整参数表。
 */
export interface GalleryUrlState {
  q?: string;
  /** 来源：剪藏 / 上传（其它）；null = 不限。 */
  source?: "clip" | "upload" | null;
  /** `formal` = 仅正式文档（排除草稿）。 */
  inbox?: "formal" | null;
  /** `oldest` = 最早在前；缺省最新在前。 */
  sort?: "oldest" | null;
  /** 近 N 天（目前只有 7）。 */
  days?: 7 | null;
  /** 索引分支（根 / 子索引文档 id）。 */
  idx?: string | null;
  /** 只看某篇文档（文档页「本文 N 张图」入口）。 */
  doc?: string | null;
  /** 只看某个主题页的来源文档附图（主题卡封面 / 徽标入口）。 */
  topic?: string | null;
  /** 含团队共享（默认只看自己）。 */
  shared?: boolean | null;
  /** 只看缺描述的图（体检入口）。 */
  captionMissing?: boolean | null;
}

export function galleryHref(state: GalleryUrlState): string {
  const search = new URLSearchParams();
  if (state.q?.trim()) search.set("q", state.q.trim());
  if (state.source) search.set("source", state.source);
  if (state.inbox === "formal") search.set("inbox", "formal");
  if (state.sort === "oldest") search.set("sort", "oldest");
  if (state.days) search.set("days", String(state.days));
  if (state.idx) search.set("idx", state.idx);
  if (state.doc) search.set("doc", state.doc);
  if (state.topic) search.set("topic", state.topic);
  if (state.shared) search.set("shared", "1");
  if (state.captionMissing) search.set("caption", "missing");
  const query = search.toString();
  return query ? `/docs/gallery?${query}` : "/docs/gallery";
}
