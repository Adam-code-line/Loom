/**
 * 工件（Artifact）—— 从对话里"提升"出来的、可继续精修的页面级对象。
 *
 * 设计要点：
 *   - 一个工件 = 一串有序的区块节点（ArtifactBlockNode[]）+ 一个主题。
 *   - 区块的 kind 直接引用中央 Registry 里的 BlockSpec.kind，
 *     所以「对话里能渲染的块」与「工作台里能编辑的块」是同一套协议。
 *   - 检视器表单不写死：由 BlockSpec.schema（Zod）自动派生，见 lib/schema/inspector-fields.ts。
 *
 * 存档格式刻意保持"纯 JSON"（props 是 Record<string, unknown>），
 * 这样落 SQLite / 写 localStorage / 走 HTTP 都是同一份数据，无需序列化适配层。
 */

export interface ArtifactBlockNode {
  /** 节点唯一 id，用于 React key / 选中态 / 拖拽排序。 */
  id: string;
  /** 引用 BlockSpec.kind，例如 "hero" / "features" / "pricing-card"。 */
  kind: string;
  /** 已经过 BlockSpec.schema 校验的属性负载。 */
  props: Record<string, unknown>;
}

export interface Artifact {
  id: string;
  /** 工件名，显示在顶栏与项目列表。 */
  name: string;
  /** 一句话描述，用于项目卡片与分享页 meta。 */
  description: string;
  /** 主题 id，引用 Registry 中的 Theme。 */
  themeId: string;
  blocks: ArtifactBlockNode[];
  createdAt: number;
  updatedAt: number;
  /** 已发布时记录发布时间与分享 id（任务 6 使用）。 */
  publishedAt?: number;
  shareId?: string;
}

/**
 * 工件为空时的兜底内容：一个能立刻看到效果的最小示例。
 * 正常路径下工件都由对话「转工件」带来真实块，这里只是防止出现空白仓库。
 */
export function createDefaultBlocks(): ArtifactBlockNode[] {
  return [
    {
      id: "blk_hero",
      kind: "hero",
      props: {
        eyebrow: "Loom 0.1",
        title: "把对话编织成任意界面",
        subtitle:
          "描述你想要的页面，Loom 会把它拆成一组区块；收进工件后每一块都能单独查看、移除、分享。",
        primaryCta: "免费开始",
        secondaryCta: "看示例",
        align: "center",
      },
    },
    {
      id: "blk_features",
      kind: "features",
      props: {
        title: "为什么是区块化的",
        subtitle: "页面不再是黑盒 HTML，而是一组可复用、可单独查看的积木。",
        items: [
          {
            icon: "Layers",
            title: "结构可读",
            desc: "每个区块都有明确字段，AI 与人都能理解、修改、复用它。",
          },
          {
            icon: "SlidersHorizontal",
            title: "逐项可调",
            desc: "文案、配色、按钮、排列方式全部参数化，改一处不必重写整页。",
          },
          {
            icon: "Share2",
            title: "随时可发",
            desc: "定稿后一键发布，得到一个可分享的只读快照页面。",
          },
        ],
      },
    },
    {
      id: "blk_cta",
      kind: "cta",
      props: {
        title: "现在就开始编织",
        subtitle: "三步得到属于你的产品页：描述、精修、发布。",
        buttonLabel: "进入对话",
        buttonHref: "#",
      },
    },
  ];
}

export function createArtifact(partial?: Partial<Artifact>): Artifact {
  const now = Date.now();
  return {
    id: partial?.id ?? `art_${Math.random().toString(36).slice(2, 10)}`,
    name: partial?.name ?? "未命名工件",
    description: partial?.description ?? "",
    // 默认主题必须能在 PREVIEW_THEMES 里找到（工作台顶栏的 select 是受控组件，
    // 若给一个不存在的 id，下拉框会显示第一项但 value 对不上，容易埋下难查的偏差）。
    themeId: partial?.themeId ?? "slate",
    blocks: partial?.blocks ?? createDefaultBlocks(),
    createdAt: partial?.createdAt ?? now,
    updatedAt: partial?.updatedAt ?? now,
  };
}
