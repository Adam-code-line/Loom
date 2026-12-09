import {
  ArrowRight,
  FileText,
  Inbox,
  Library,
  ListChecks,
  MessageSquare,
  Sparkles,
  Sunrise,
} from "lucide-react";
import type { LucideIcon } from "lucide-react";

/**
 * 首页（Landing）的全部文案与结构数据。
 *
 * 为什么单独放一个文件：
 *   首页是**最常改、改起来最不该有风险**的地方。文案原先散在 JSX 里，
 *   改一句话要动组件、要过编译；现在改这里即可，组件只负责排布。
 *
 * 为什么是 `.ts` 而不是 `.json`：
 *   1. 图标是**组件**（`icon: MessageSquare`），JSON 里表达不了；
 *   2. `satisfies` 让字段写错、少写在编译期就报出来；
 *   3. 可以直接写 `href`，配合类型收窄避免拼错路由。
 *
 * 什么**不该**写在这里：
 *   数量（几个块 / 模型 / 主题 / 工具 / 包）不写死——它们从
 *   `registryStats()` 实时读，否则改一次扩展就过期一次。
 *   见 `src/app/page.tsx` 里的用法，以及 `verify/landing.test.ts` 的校验。
 *
 * P5 起首页叙事改为「织机」：对话是纱线 → 文档是布 → 主题页是纹样。
 * 展示组件（LiveDemo / 场景 tab / 块墙）已退役，交互演示交给
 * `components/landing/LoomHero.tsx` 与 `KnowledgeWeave.tsx` 两块画布。
 */

export interface LandingStep {
  icon: LucideIcon;
  /** 工序名：产生 / 沉淀 / 复用。 */
  kicker: string;
  title: string;
  desc: string;
}

/** 知识织锦演示图的节点形态（与图谱页 /docs/graph 同一套口径）。 */
export type WeaveKind = "synthesis" | "index" | "doc" | "draft";

export interface WeaveDemoNode {
  id: string;
  label: string;
  kind: WeaveKind;
  /** 归一化坐标（0–1），手摆的布局比力导向稳。 */
  x: number;
  y: number;
}

export interface WeaveDemoLink {
  source: string;
  target: string;
  type: "cite" | "tag" | "similar";
}

export interface LandingContent {
  header: {
    nav: { href: string; label: string }[];
    cta: { href: string; label: string };
  };
  hero: {
    eyebrow: string;
    titleLines: string[];
    subtitle: string;
    primary: { href: string; label: string };
    secondary: { href: string; label: string };
    /** 画布下的一句眉题。 */
    canvasCaption: string;
    /** 画布旁的操作提示（告诉用户可以上手拨线）。 */
    canvasHint: string;
  };
  steps: { title: string; desc: string; items: LandingStep[] };
  weave: {
    title: string;
    desc: string;
    hint: string;
    cta: { href: string; label: string };
    nodes: WeaveDemoNode[];
    links: WeaveDemoLink[];
  };
  agent: {
    kicker: string;
    title: string;
    desc: string;
    points: Array<{ icon: LucideIcon; title: string; desc: string }>;
  };
  registry: { label: string; aside: string; title: string; desc: string };
  cta: {
    title: string;
    desc: string;
    primary: { href: string; label: string };
    secondary: { href: string; label: string };
  };
  footer: { tagline: string; links: { href: string; label: string }[] };
}

export const landing = {
  header: {
    // 顺序与左轨一致：对话（入口）→ 知识库（成品）→ 图谱 → 工作台（Agent）
    nav: [
      { href: "/c/new", label: "对话" },
      { href: "/docs/wiki", label: "知识库" },
      { href: "/docs/graph", label: "图谱" },
      { href: "/today?view=all", label: "工作台" },
    ],
    cta: { href: "/c/new", label: "开始" },
  },

  hero: {
    eyebrow: "Loom · 本地自托管的个人智库",
    titleLines: ["对话是纱线，", "知识是织出来的布。"],
    subtitle:
      "聊散的结论、各处的上下文——在 Loom 里织一次就留着：回答定稿成文档，文档反哺 AI，越用越值钱。",
    primary: { href: "/c/new", label: "开始对话" },
    secondary: { href: "/docs/graph", label: "看看知识图谱" },
    canvasCaption: "对话 · 文档 · 主题页 —— 一匹织出来的知识",
    canvasHint: "指针放到经线上，拨一缕。",
  },

  steps: {
    title: "一块布是怎么织出来的",
    desc: "三条主线对应三道织造工序——知识在 Loom 里也是这么一层层织起来的。",
    items: [
      {
        icon: MessageSquare,
        kicker: "产生",
        title: "对话是布料的出生方式",
        desc: "AI 的回复不是一段文字，而是一串类型化块：图表、表格、表单、示意图流式织出，能看、能点、能改、能回问。",
      },
      {
        icon: FileText,
        kicker: "沉淀",
        title: "好内容定稿成文档",
        desc: "每条回答一键成稿。目录、标签、版本、检索、分享都以文档为边界——上下文从对话里来，但不困在对话里。",
      },
      {
        icon: Sparkles,
        kicker: "复用",
        title: "文档反哺 AI",
        desc: "高频知识前置编译成主题页，长尾知识即时检索——RAG 管长尾、Wiki 管高频，同一段上下文只织一遍。",
      },
    ],
  },

  weave: {
    title: "相关文档不是列表，是布面上连着的线",
    desc: "引用、共同标签、语义相似——三种真实关联把文档织在一起。悬停一颗线头，看它连着谁。",
    hint: "这里是演示数据；你自己的图谱，从第一篇文档开始生长。",
    cta: { href: "/docs/graph", label: "打开我的知识图谱" },
    // 手摆的演示布局：主题页居中外围，文档成簇，草稿挂在边上。
    nodes: [
      { id: "blocks", label: "块协议", kind: "synthesis", x: 0.3, y: 0.28 },
      { id: "agent", label: "Agent 编排", kind: "synthesis", x: 0.72, y: 0.24 },
      { id: "context", label: "上下文系统", kind: "index", x: 0.22, y: 0.64 },
      { id: "stream", label: "流式渲染管线", kind: "doc", x: 0.46, y: 0.16 },
      { id: "retrieval", label: "检索与切片", kind: "doc", x: 0.1, y: 0.48 },
      { id: "write-path", label: "文档写路径", kind: "doc", x: 0.4, y: 0.72 },
      { id: "permissions", label: "团队权限模型", kind: "doc", x: 0.6, y: 0.6 },
      { id: "tasks", label: "任务与提案", kind: "doc", x: 0.88, y: 0.42 },
      { id: "compile", label: "主题页编译", kind: "draft", x: 0.56, y: 0.4 },
      { id: "visual", label: "织机视觉规范", kind: "draft", x: 0.82, y: 0.8 },
    ],
    links: [
      { source: "context", target: "retrieval", type: "cite" },
      { source: "blocks", target: "stream", type: "cite" },
      { source: "agent", target: "tasks", type: "cite" },
      { source: "agent", target: "compile", type: "tag" },
      { source: "write-path", target: "permissions", type: "tag" },
      { source: "tasks", target: "compile", type: "tag" },
      { source: "compile", target: "write-path", type: "similar" },
      { source: "visual", target: "blocks", type: "similar" },
      { source: "tasks", target: "write-path", type: "similar" },
      { source: "stream", target: "compile", type: "similar" },
    ],
  },

  agent: {
    kicker: "阶段六 · Agent 编排已就位",
    title: "还有一台替你理线的织机",
    desc: "后台的 Agent 不写正文、不碰定稿——它只递提案。你负责判断与签收，它负责把杂乱的线理顺。",
    points: [
      {
        icon: Inbox,
        title: "收件箱整理",
        desc: "散落的对话自动整理成草稿，只留下值得织的线头。",
      },
      {
        icon: ListChecks,
        title: "文档体检",
        desc: "发现过期、断链与重复，提交低风险编辑提案，签收即生效。",
      },
      {
        icon: Sunrise,
        title: "每日简报",
        desc: "每天早上递上一份库况：昨天织了什么、今天可以织什么。",
      },
      {
        icon: Library,
        title: "主题页编译",
        desc: "标签聚出主题簇，把散落的文档编译成一篇主题页。",
      },
    ],
  },

  registry: {
    label: "运行时注册表",
    aside: "首页的数字实时取自注册表，没有一个是写死的",
    title: "由注册表驱动",
    desc: "块、模型、主题、工具都注册在运行时注册表里。扩展包声明需要的能力（网络 / 存储 / 工具 / 视觉），宿主缺哪个就在加载阶段降级，并说明原因——不会装了却静默失效。",
  },

  cta: {
    title: "从一句话开始织",
    desc: "没配 Key 也能进演示模式：完整走一遍对话 → 文档 → 主题页的链路。",
    primary: { href: "/c/new", label: "开始对话" },
    secondary: { href: "/settings/extensions", label: "看看扩展" },
  },

  footer: {
    tagline: "Loom · 本地自托管的知识织机。",
    links: [
      { href: "/docs/wiki", label: "知识库" },
      { href: "/docs/graph", label: "图谱" },
      { href: "/c/new", label: "新对话" },
      { href: "/settings/extensions", label: "扩展管理" },
    ],
  },
} satisfies LandingContent;

/** 首页各处 CTA 的箭头（顶栏 / Hero / CTA 区共用，避免各写一次）。 */
export const arrowIcon = ArrowRight;
