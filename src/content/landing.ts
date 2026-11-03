import {
  ArrowRight,
  BarChart3,
  Blocks,
  Boxes,
  ClipboardList,
  FileText,
  LayoutTemplate,
  MousePointerClick,
  MessageSquare,
  Puzzle,
  Shapes,
  Share2,
  Sparkles,
  Table,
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
 *   1. 图标是**组件**（`icon: Blocks`），JSON 里表达不了，只能退化成
 *      字符串 + 一张映射表，两个地方要对得上；
 *   2. `satisfies` 让字段写错、少写在编译期就报出来；
 *   3. 可以直接写 `href`，配合类型收窄避免拼错路由。
 *
 * 什么**不该**写在这里：
 *   数量（几个块 / 模型 / 主题 / 工具 / 包）不写死——它们从
 *   `registryStats()` 实时读，否则改一次扩展就过期一次。
 *   见 `src/app/page.tsx` 里的用法，以及 `verify/landing.ts` 的校验。
 */

/** 一个图标 + 一句卖点。icon 存组件而不是字符串，省掉一层映射。 */
export interface Capability {
  icon: LucideIcon;
  title: string;
  desc: string;
}

/**
 * 首页展示的块。
 *
 * `kind` 必须与 Registry 里真实注册的块一致 ——
 * `verify/landing.ts` 会逐个核对，写错（或块被删了）会红。
 * `desc` 是**给人看**的一句话，不等于块的 `description`（那是给模型看的）。
 */
export interface BlockShowcase {
  kind: string;
  icon: LucideIcon;
  label: string;
  desc: string;
}

export interface FlowStep {
  icon: LucideIcon;
  title: string;
  desc: string;
}

export interface LandingContent {
  header: { nav: { href: string; label: string }[]; cta: { href: string; label: string } };
  hero: {
    eyebrow: string;
    titleLines: string[];
    subtitle: string;
    placeholder: string;
    cta: string;
    hint: string;
  };
  capabilities: Capability[];
  blocks: { title: string; desc: string; items: BlockShowcase[] };
  flow: { title: string; desc: string; steps: FlowStep[] };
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
    // 顺序与侧边栏一致：对话（入口）→ 文档（成品）→ 项目（全部产物）
    nav: [
      { href: "/c/new", label: "新对话" },
      { href: "/docs", label: "文档" },
      { href: "/projects", label: "我的项目" },
    ],
    cta: { href: "/c/new", label: "开始" },
  },

  hero: {
    eyebrow: "Loom 0.1 · 富渲染 · 富交互 · 扩展优先",
    titleLines: ["把对话", "编织成任意界面。"],
    subtitle:
      "AI 的回复不再是一段文本，而是一串类型化块——图表、表格、表单、示意图、整页提案流式渲染出来，能点、能改、能收藏。",
    placeholder: "例如：对比一下 React 与 Vue 的虚拟 DOM，并画一张图",
    cta: "开始",
    hint: "一个 Key 都不配也能体验：内置演示模式会播放全部能力",
  },

  // 三栏：富渲染 / 富交互 / 可扩展 —— 对应项目现在真正的三条主线
  capabilities: [
    {
      icon: Blocks,
      title: "富渲染",
      desc: "7 类块流式调度：Markdown、白名单组件、图表、Canvas、表格、表单、整页提案。模型写围栏，服务端校验，渲染器各司其职。",
    },
    {
      icon: MousePointerClick,
      title: "富交互",
      desc: "块不是死的：悬浮取值、点击追问、表格点表头排序、表单填完回传，还能就地改完直接回写这条消息。",
    },
    {
      icon: Puzzle,
      title: "可扩展",
      desc: "块、模型、主题、工具都注册在运行时注册表里。丢一个文件进 src/extensions/，框架一行代码都不用改。",
    },
  ],

  blocks: {
    title: "块是这里的公民",
    desc: "每一种块都有 Zod schema：它同时用于校验渲染、派生编辑表单、生成给模型看的示例——一处定义，三处生效。",
    items: [
      { kind: "markdown", icon: FileText, label: "Markdown", desc: "正文、代码块、表格与列表，默认形态" },
      { kind: "component", icon: Boxes, label: "白名单组件", desc: "受控 React 组件，渲染前先过 schema" },
      { kind: "chart", icon: BarChart3, label: "图表", desc: "柱状 / 折线 / 饼图，悬浮取值，点击追问" },
      { kind: "canvas", icon: Shapes, label: "示意图", desc: "自绘 SVG 的架构图与流程，比文字直观" },
      { kind: "table", icon: Table, label: "表格", desc: "点表头排序，点某一行接着问" },
      { kind: "form", icon: ClipboardList, label: "表单", desc: "收集结构化输入，提交即作为下一轮输入" },
      { kind: "artifact", icon: LayoutTemplate, label: "整页提案", desc: "一次给出完整页面，可收进工件" },
    ],
  },

  flow: {
    title: "四步，从一句话到能用的界面",
    desc: "整个过程都在对话里完成，不需要跳转到别的编辑器。",
    steps: [
      { icon: MessageSquare, title: "说出需求", desc: "像平常一样提问。要图、要表、要页面，直接说就行。" },
      { icon: Sparkles, title: "AI 产出块", desc: "模型调工具填参数，围栏由服务端生成——不会写出坏 JSON。" },
      { icon: MousePointerClick, title: "点着改", desc: "悬浮取值、点击追问、就地编辑回写，不用重聊一遍。" },
      {
        icon: Share2,
        title: "定稿与分享",
        desc: "整段回答存成文档（可搜索、可继续写），满意的块收进工件，发布成只读链接。",
      },
    ],
  },

  registry: {
    label: "运行时注册表",
    aside: "extensions / blocks · providers · themes · tools · packs",
    title: "由注册表驱动",
    desc: "扩展包会声明需要的能力（网络 / 存储 / 工具 / 视觉），宿主缺哪个就在加载阶段降级，并说明原因——不会装了却静默失效。",
  },

  cta: {
    title: "从一个问题开始",
    desc: "没配 Key 也能进演示模式，完整走一遍「块协议 → 流式渲染 → 收藏成工件」的链路。",
    primary: { href: "/c/new", label: "开始对话" },
    secondary: { href: "/settings/extensions", label: "看看扩展" },
  },

  footer: {
    tagline: "Loom · 把任意对话编织成任意界面。",
    links: [
      { href: "/projects", label: "我的项目" },
      { href: "/docs", label: "文档" },
      { href: "/c/new", label: "新对话" },
      { href: "/settings/extensions", label: "扩展管理" },
    ],
  },
} satisfies LandingContent;

/** 首页各处 CTA 的箭头（顶栏 / Hero / CTA 区共用，避免各写一次）。 */
export const arrowIcon = ArrowRight;
